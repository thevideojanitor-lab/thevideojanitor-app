import { createHmac } from "node:crypto"
import { beforeEach, describe, expect, it, vi } from "vitest"

// The real server functions, with Deno and the network replaced. Every outgoing
// call is recorded, so a test can say "no money moved" and mean it.

const CLIENT = "3f0d6c52-6f0e-4c1b-9d3a-2a1f6f0b7c11"

type Handler = (req: Request) => Promise<Response>
type Call = { method: string; url: string; body: unknown }

const ENV: Record<string, string> = {
  SUPABASE_URL: "https://db.test",
  SUPABASE_ANON_KEY: "anon",
  SUPABASE_SERVICE_ROLE_KEY: "service",
  RAZORPAY_KEY_ID: "key",
  RAZORPAY_KEY_SECRET: "key-secret",
  RAZORPAY_WEBHOOK_SECRET: "webhook-secret",
  STRIPE_SECRET_KEY: "stripe",
}

let env: Record<string, string>
let calls: Call[]
/** Answers for this test, by the start of the URL. First match wins. */
let answers: [string, unknown][]

beforeEach(() => {
  env = { ...ENV }
  calls = []
  answers = []
  vi.spyOn(console, "error").mockImplementation(() => {})
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init)
    const text = await req.text()
    calls.push({ method: req.method, url: req.url, body: text.startsWith("{") ? JSON.parse(text) : text })
    const answer = answers.find(([prefix]) => req.url.startsWith(prefix))?.[1] ?? {}
    return Response.json(answer)
  })
})

async function load(name: string): Promise<Handler> {
  let handler: Handler | undefined
  vi.stubGlobal("Deno", { env: { get: (key: string) => env[key] }, serve: (h: Handler) => (handler = h) })
  vi.resetModules()
  await import(`../functions/${name}/index.ts`)
  return handler!
}

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request("https://functions.test", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer user-token", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })

const callsTo = (prefix: string) => calls.filter((c) => c.url.startsWith(prefix))

describe.each([
  { fn: "trigger-razorpay-payout", gateway: "https://api.razorpay.com", currency: "INR", other: "USD" },
  { fn: "trigger-stripe-payout", gateway: "https://api.stripe.com", currency: "USD", other: "INR" },
])("$fn", ({ fn, gateway, currency, other }) => {
  const signedInAs = (adminRole: string | null, payout: object = {}) => {
    answers = [
      ["https://db.test/auth/v1/user", { id: "user-1", email: "a@example.com" }],
      ["https://db.test/rest/v1/users", { admin_role: adminRole }],
      ["https://db.test/rest/v1/editor_payouts", { id: "p1", editor_id: "e1", amount: 2500, currency, status: "pending", ...payout }],
      ["https://db.test/rest/v1/editor_profiles", { upi_id: "asha@upi", bank_details_verified: true, stripe_account_id: "acct_1" }],
      [gateway, { id: "gw_1" }],
    ]
  }

  it.each([null, "ops_admin"])("refuses admin role %s and sends no money", async (role) => {
    signedInAs(role)
    const res = await (await load(fn))(post({ payoutId: "p1" }))
    expect(res.status).toBe(403)
    expect(callsTo(gateway)).toEqual([])
  })

  it.each(["super_admin", "finance_admin"])("pays for %s and marks the payout as paid", async (role) => {
    signedInAs(role)
    const res = await (await load(fn))(post({ payoutId: "p1" }))
    expect(res.status).toBe(200)
    expect(callsTo(gateway).length).toBeGreaterThan(0)
    const update = calls.find((c) => c.method === "PATCH")
    expect(update?.body).toMatchObject({ status: "paid" })
  })

  it("refuses a payout that was already paid or is in the other currency", async () => {
    signedInAs("super_admin", { status: "paid" })
    expect((await (await load(fn))(post({ payoutId: "p1" }))).status).toBe(400)
    signedInAs("super_admin", { currency: other })
    expect((await (await load(fn))(post({ payoutId: "p1" }))).status).toBe(400)
    expect(callsTo(gateway)).toEqual([])
  })
})

describe("razorpay-webhook", () => {
  const signed = (event: unknown, secret = ENV.RAZORPAY_WEBHOOK_SECRET) => {
    const body = JSON.stringify(event)
    return post(body, { "x-razorpay-signature": createHmac("sha256", secret).update(body).digest("hex") })
  }
  const charged = {
    event: "subscription.charged",
    payload: {
      subscription: { entity: { id: "sub_new", current_end: 1_800_000_000 } },
      payment: { entity: { id: "pay_1", amount: 599900 } },
    },
  }

  it("ignores a message with a wrong signature, or when no secret is set", async () => {
    const handler = await load("razorpay-webhook")
    expect((await handler(signed(charged, "wrong"))).status).toBe(400)
    delete env.RAZORPAY_WEBHOOK_SECRET
    expect((await handler(signed(charged))).status).toBe(400)
    expect(calls).toEqual([])
  })

  it("on a plan change, cancels the old subscription and grants the new plan's credits", async () => {
    answers = [
      ["https://db.test/rest/v1/subscriptions?select=plan", { plan: "deep_clean", client_id: CLIENT, credits_total: 950, amount_paid: 599900, currency: "INR" }],
      ["https://db.test/rest/v1/subscriptions?select=id", [{ id: "row-old", gateway_subscription_id: "sub_old" }]],
      ["https://db.test/rest/v1/platform_config", { value: { deep_clean: { credits: 950 } } }],
      ["https://db.test/rest/v1/rpc/grant_plan_credits", true],
    ]
    const res = await (await load("razorpay-webhook"))(signed(charged))
    expect(res.status).toBe(200)

    expect(callsTo("https://api.razorpay.com/v1/subscriptions/sub_old/cancel")).toHaveLength(1)
    const oldRow = calls.find((c) => c.method === "PATCH" && c.url.includes("id=eq.row-old"))
    expect(oldRow?.body).toMatchObject({ status: "cancelled" })
    expect(callsTo("https://db.test/rest/v1/rpc/grant_plan_credits")[0].body).toMatchObject({
      p_payment_id: "pay_1", p_subscription_id: "sub_new", p_credits: 950, p_amount: 599900,
    })
  })

  it("leaves the client's other subscription alone when a charge arrives a second time", async () => {
    answers = [
      ["https://db.test/rest/v1/subscriptions?select=plan", { plan: "quick_sweep", client_id: CLIENT, credits_total: 350, amount_paid: 249900, currency: "INR" }],
      ["https://db.test/rest/v1/subscriptions?select=id", [{ id: "row-current", gateway_subscription_id: "sub_current" }]],
      ["https://db.test/rest/v1/rpc/grant_plan_credits", false],
    ]
    const res = await (await load("razorpay-webhook"))(signed(charged))
    expect(res.status).toBe(200)
    expect(callsTo("https://api.razorpay.com")).toEqual([])
    expect(calls.filter((c) => c.method === "PATCH")).toEqual([])
  })

  it("takes the credits of a pack from the order, not from the payment", async () => {
    answers = [
      ["https://api.razorpay.com/v1/orders/order_1", { notes: { userId: "c1", credits: "100" } }],
      ["https://db.test/rest/v1/rpc/grant_pack_credits", true],
    ]
    await (await load("razorpay-webhook"))(signed({
      event: "payment.captured",
      payload: { payment: { entity: { id: "pay_2", order_id: "order_1", notes: { userId: "c1", credits: "9999" } } } },
    }))
    expect(callsTo("https://db.test/rest/v1/rpc/grant_pack_credits")[0].body).toEqual({
      p_payment_id: "pay_2", p_client_id: "c1", p_credits: 100,
    })
  })
})

describe("match-editor", () => {
  const signedInAs = (userId: string, adminRole: string | null = null) => {
    answers = [
      ["https://db.test/auth/v1/user", { id: userId, email: "a@example.com" }],
      ["https://db.test/rest/v1/users", { admin_role: adminRole }],
      ["https://db.test/rest/v1/requests", { id: "r1", client_id: "owner", status: "pending_match" }],
      ["https://db.test/rest/v1/editor_profiles", []],
    ]
  }

  it("works for the owner of the request and for admins, not for other accounts", async () => {
    const handler = await load("match-editor")
    signedInAs("owner")
    expect((await handler(post({ requestId: "r1" }))).status).toBe(200)
    signedInAs("someone", "ops_admin")
    expect((await handler(post({ requestId: "r1" }))).status).toBe(200)
    signedInAs("someone")
    expect((await handler(post({ requestId: "r1" }))).status).toBe(404)
  })
})

describe("functions called by a server", () => {
  it.each([
    ["run-cron-jobs", "CRON_SECRET"],
    ["send-notification", "SEND_NOTIFICATION_HOOK_SECRET"],
  ])("%s needs its secret, and stays closed when none is set", async (fn, name) => {
    answers = [["https://db.test/rest/v1/requests", []]]
    const handler = await load(fn)
    expect((await handler(post({}, { Authorization: "Bearer undefined" }))).status).toBe(401)
    env[name] = "server-secret"
    expect((await handler(post({}, { Authorization: "Bearer wrong" }))).status).toBe(401)
    expect(calls).toEqual([])
    expect((await handler(post({}, { Authorization: "Bearer server-secret" }))).status).toBe(200)
  })
})
