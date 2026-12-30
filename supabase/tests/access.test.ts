import { afterAll, beforeAll, describe, expect, it } from "vitest"
import type { PGlite } from "@electric-sql/pglite"
import { as, createTestDb, makeAdmin, signUp, type Account } from "./db"

// Who can read and change what, checked against the real migrations.
let db: PGlite
let client: Account
let otherClient: Account
let editor: Account
let admin: Account
let requestId: string

beforeAll(async () => {
  db = await createTestDb()
  client = await signUp(db, "client", "client@example.com")
  otherClient = await signUp(db, "client", "other@example.com")
  editor = await signUp(db, "editor", "editor@example.com")
  admin = await signUp(db, "client", "admin@example.com")
  await makeAdmin(db, admin)

  await as(db, editor, "insert into editor_profiles (user_id, display_name, is_active, rating) values ($1, 'Asha', true, 4)", [editor.id])
  await db.query("update editor_profiles set bank_account_number = '000111222' where user_id = $1", [editor.id])

  const { rows } = await db.query<{ id: string }>(
    `insert into requests (client_id, editor_id, status, edit_type, credits_cost)
     values ($1, $2, 'delivered', 'basic', 50) returning id`,
    [client.id, editor.id],
  )
  requestId = rows[0].id
}, 60_000)

afterAll(() => db.close())

describe("accounts", () => {
  it("gives a new sign-up the chosen role and no admin role", async () => {
    const rows = await as(db, client, "select role, admin_role from users")
    expect(rows).toEqual([{ role: "client", admin_role: null }])
  })

  it("lets a Google sign-in choose a role once", async () => {
    const google = await signUp(db, null, "google@example.com")
    await as(db, google, "insert into users (id, email, role) values ($1, $2, 'editor')", [google.id, google.email])
    expect(await as(db, google, "select role from users")).toEqual([{ role: "editor" }])
    await expect(as(db, google, "update users set role = 'client' where id = $1", [google.id])).rejects.toThrow("permission denied")
  })

  it("keeps admin_role out of reach of the API", async () => {
    await expect(as(db, client, "update users set admin_role = 'super_admin' where id = $1", [client.id])).rejects.toThrow("permission denied")
  })

  it("does not accept another person's email", async () => {
    const google = await signUp(db, null, "me@example.com")
    await expect(
      as(db, google, "insert into users (id, email, role) values ($1, 'someone@example.com', 'client')", [google.id]),
    ).rejects.toThrow("row-level security")
  })
})

describe("requests", () => {
  it("shows a request to its client, its editor and admins only", async () => {
    const count = async (who: Account) => (await as(db, who, "select id from requests where id = $1", [requestId])).length
    expect([await count(client), await count(editor), await count(admin), await count(otherClient)]).toEqual([1, 1, 1, 0])
  })

  it("cannot be created without paying credits", async () => {
    await expect(
      as(db, client, "insert into requests (client_id, edit_type, credits_cost) values ($1, 'premium', 0)", [client.id]),
    ).rejects.toThrow("row-level security")
  })

  it("does not let a client change the price or pick an editor", async () => {
    await expect(as(db, client, "update requests set credits_cost = 0 where id = $1", [requestId])).rejects.toThrow("REQUEST_FIELD_READ_ONLY")
    await expect(as(db, client, "update requests set editor_id = $2 where id = $1", [requestId, otherClient.id])).rejects.toThrow("REQUEST_CHANGE_NOT_ALLOWED")
  })

  it("counts every revision and stops after three", async () => {
    const askForChanges = "update requests set status = 'in_revision', revision_round = revision_round + 1 where id = $1"
    for (let round = 1; round <= 3; round++) {
      await as(db, client, askForChanges, [requestId])
      await db.query("update requests set status = 'delivered' where id = $1", [requestId])
    }
    await expect(as(db, client, askForChanges, [requestId])).rejects.toThrow("Maximum 3 revisions")
    await expect(as(db, client, "update requests set revision_round = 0 where id = $1", [requestId])).rejects.toThrow("REQUEST_CHANGE_NOT_ALLOWED")
  })

  it("lets the client swap the editor and approve a delivery", async () => {
    const { rows } = await db.query<{ id: string }>(
      `insert into requests (client_id, editor_id, status, edit_type, credits_cost)
       values ($1, $2, 'matched', 'basic', 50) returning id`,
      [client.id, editor.id],
    )
    const swapped = await as(db, client, "update requests set editor_id = null, status = 'pending_match' where id = $1 returning status", [rows[0].id])
    expect(swapped).toEqual([{ status: "pending_match" }])

    await db.query("update requests set editor_id = $2, status = 'delivered' where id = $1", [rows[0].id, editor.id])
    const approved = await as(db, client, "update requests set status = 'approved' where id = $1 returning status", [rows[0].id])
    expect(approved).toEqual([{ status: "approved" }])
  })
})

describe("editor profiles", () => {
  it("start inactive, with the default rating", async () => {
    expect(await as(db, editor, "select is_active, rating::float from editor_profiles")).toEqual([{ is_active: false, rating: 5 }])
  })

  it("can be edited by the editor, except for the score", async () => {
    await as(db, editor, "update editor_profiles set bio = 'Short and punchy' where user_id = $1", [editor.id])
    await expect(as(db, editor, "update editor_profiles set rating = 5, completed_count = 99 where user_id = $1", [editor.id])).rejects.toThrow("EDITOR_FIELD_READ_ONLY")
    await expect(as(db, editor, "update editor_profiles set is_active = true where user_id = $1", [editor.id])).rejects.toThrow("EDITOR_FIELD_READ_ONLY")
  })

  it("are switched on by an admin", async () => {
    const rows = await as(db, admin, "update editor_profiles set is_active = true where user_id = $1 returning is_active", [editor.id])
    expect(rows).toEqual([{ is_active: true }])
  })

  it("show a client the name and rating of their editor, not the row", async () => {
    expect(await as(db, client, "select * from assigned_editors()")).toEqual([
      { user_id: editor.id, display_name: "Asha", avatar_url: null, rating: "5.00" },
    ])
    expect(await as(db, client, "select * from editor_profiles")).toEqual([])
    expect(await as(db, otherClient, "select * from assigned_editors()")).toEqual([])
  })
})

describe("messages", () => {
  it("are sent under your own name and can only be marked as read", async () => {
    const send = "insert into messages (request_id, sender_id, body) values ($1, $2, 'Hello')"
    await as(db, client, send, [requestId, client.id])
    await expect(as(db, client, send, [requestId, editor.id])).rejects.toThrow("row-level security")
    await expect(as(db, otherClient, send, [requestId, otherClient.id])).rejects.toThrow("row-level security")

    expect(await as(db, editor, "update messages set read_at = now() returning body")).toEqual([{ body: "Hello" }])
    await expect(as(db, editor, "update messages set body = 'Changed'")).rejects.toThrow("permission denied")
  })
})

describe("payouts", () => {
  it("are read by the editor and created by nobody else than the server or an admin", async () => {
    const create = "insert into editor_payouts (editor_id, request_id, amount, currency) values ($1, $2, 150000, 'INR')"
    await expect(as(db, editor, create, [editor.id, requestId])).rejects.toThrow("row-level security")
    await expect(as(db, client, create, [editor.id, requestId])).rejects.toThrow("row-level security")
    await as(db, admin, create, [editor.id, requestId])
    expect(await as(db, editor, "select amount from editor_payouts")).toEqual([{ amount: 150000 }])
    expect(await as(db, client, "select amount from editor_payouts")).toEqual([])
  })
})
