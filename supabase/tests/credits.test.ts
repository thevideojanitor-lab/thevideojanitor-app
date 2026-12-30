import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import type { PGlite } from "@electric-sql/pglite"
import { as, createTestDb, signUp, type Account } from "./db"

// The credit balance, checked against the real migrations.
let db: PGlite
let client: Account

const balance = async () => (await as<{ credits_remaining: number }>(db, client, "select credits_remaining from subscriptions"))[0].credits_remaining

const submit = (editType: string, ratios: string[], footageType = "drive_link") =>
  as<{ id: string }>(
    db,
    client,
    "select submit_request($1, $2, '{\"description\":\"Launch clip\"}', 'https://drive.example/clip', $3) as id",
    [editType, ratios, footageType],
  )

beforeAll(async () => {
  db = await createTestDb()
  client = await signUp(db, "client", "client@example.com")
}, 60_000)

afterAll(() => db.close())

beforeEach(async () => {
  await db.exec("delete from requests; delete from subscriptions; delete from processed_payments")
  await db.query(
    `insert into subscriptions (client_id, gateway, gateway_subscription_id, plan, credits_total, credits_remaining, currency, amount_paid, status)
     values ($1, 'razorpay', 'sub_1', 'quick_sweep', 350, 120, 'INR', 249900, 'active')`,
    [client.id],
  )
})

describe("submitting a request", () => {
  it("takes the price from the settings: 50 for a basic edit, 10 for each extra format", async () => {
    await submit("basic", ["9:16", "1:1", "16:9"])
    expect(await balance()).toBe(50)
    expect(await as(db, client, "select status, credits_cost from requests")).toEqual([{ status: "pending_match", credits_cost: 70 }])
  })

  it("is refused when the balance is too low, and nothing changes", async () => {
    await submit("premium", ["9:16"])
    await expect(submit("basic", ["9:16"])).rejects.toThrow("INSUFFICIENT_CREDITS")
    expect(await balance()).toBe(20)
    expect(await as(db, client, "select id from requests")).toHaveLength(1)
  })

  it("gives the credits back when the request cannot be saved", async () => {
    await expect(submit("basic", ["9:16"], "ftp_link")).rejects.toThrow("footage_type")
    expect(await balance()).toBe(120)
  })

  it("does not work on a subscription that is not active", async () => {
    await db.exec("update subscriptions set status = 'past_due'")
    await expect(submit("basic", ["9:16"])).rejects.toThrow("INSUFFICIENT_CREDITS")
  })
})

describe("the balance", () => {
  it("cannot be changed by the client", async () => {
    expect(await as(db, client, "update subscriptions set credits_remaining = 9999 returning id")).toEqual([])
    await expect(as(db, client, "select grant_pack_credits('pay_x', $1, 500)", [client.id])).rejects.toThrow("permission denied")
    expect(await balance()).toBe(120)
  })

  it("is topped up by a credit pack, once per payment", async () => {
    const pay = () => db.query<{ added: boolean }>("select grant_pack_credits('pay_1', $1, 100) as added", [client.id])
    expect((await pay()).rows).toEqual([{ added: true }])
    expect((await pay()).rows).toEqual([{ added: false }])
    expect(await balance()).toBe(220)
  })

  it("is reset by a monthly charge, once per payment", async () => {
    const charge = () => db.query("select grant_plan_credits('pay_2', 'sub_1', 350, 249900, now() + interval '1 month')")
    await charge()
    expect(await balance()).toBe(350) // no rollover
    await submit("premium", ["9:16"])
    await charge()
    expect(await balance()).toBe(250)
  })

  it("lets a pack payment be retried when there was no active subscription yet", async () => {
    await db.exec("update subscriptions set status = 'trialing'")
    const pay = () => db.query("select grant_pack_credits('pay_3', $1, 100)", [client.id])
    await expect(pay()).rejects.toThrow("NO_ACTIVE_SUBSCRIPTION")
    await db.exec("update subscriptions set status = 'active'")
    await pay()
    expect(await balance()).toBe(220)
  })
})
