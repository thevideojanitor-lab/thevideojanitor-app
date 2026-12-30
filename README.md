# TheVideoJanitors

A platform for short-form video editing. A client sends raw footage and a short brief, the platform picks an editor, and the client reviews the result. Clients pay with a monthly plan that gives them credits.

**State: in testing, not launched.** There are no customers, no real payments and no working editors yet. Checkout has only been tried in Razorpay's test mode. It is a product by Syed Nawaz with a partner.

## Stack

| Part | Tools |
|---|---|
| Web app | React 18, TypeScript, Vite, Tailwind CSS, Zustand, React Router |
| Backend | Supabase: PostgreSQL with row level security, login, storage, live updates, server functions (Deno) |
| Services | Razorpay (plans and credit packs), Mux (video), SendGrid (email), Stripe Connect (payouts outside India, planned) |
| Checks | Vitest, ESLint, TypeScript |

## Folders

```
src/
  pages/        one folder per area: auth, dashboard (clients), editor, admin, legal
  components/   shared parts; marketing/ is for the public pages
  stores/       Zustand stores: login, credits, requests, prices, theme
  lib/          Supabase client, region and currency, price calculator
supabase/
  migrations/   the database, step by step: tables, access rules, functions
  functions/    server functions: checkout, payment webhook, matching, video upload, payouts
  tests/        tests for the database and the server functions
```

## Where to look first

1. **Paying with credits:** [`016_submit_request.sql`](supabase/migrations/016_submit_request.sql). The price, the deduction and the new request are one database transaction. The balance is checked and lowered in one statement, so two clicks at the same moment cannot spend the same credits.
2. **Payments coming in:** [`razorpay-webhook`](supabase/functions/razorpay-webhook/index.ts). It checks the signature first, cancels the old plan when a client changes plans, and counts each payment once, even when Razorpay sends the message twice.
3. **Who may do what:** [`015_access_rules_per_role.sql`](supabase/migrations/015_access_rules_per_role.sql). Row level security chooses the rows, and two small triggers protect single columns.
4. **The tests for all of this:** [`supabase/tests`](supabase/tests). They run the real migrations in an in-memory PostgreSQL and the real server functions with a fake network, so they need no account and no Docker.

## Run it

Needs Node 20 or newer.

```bash
npm install
cp .env.example .env.local   # fill in the VITE_ values of a Supabase project
npm run dev                  # http://localhost:8080
```

Login and the dashboards need a Supabase project. The server functions also need the keys listed in `.env.example`.

```bash
npm run lint        # no errors, some warnings about effect dependencies
npm run typecheck
npm test
npm run build
```

The tests cover two areas:

- **Money and access** (`supabase/tests`): credits, plan changes, webhooks, who may start a payout, and what each role can read and change.
- **Small parts of the web app** (`src/**/*.test.*`): the price calculator, status labels, the theme and shared page parts.

There are no tests that click through the pages, and none that talk to the real payment services.

## Not finished

- The second half of a job (deliver, approve, pay the editor) has screens but does not work from start to finish yet.
- Payouts have never been tried with a real gateway account. The Razorpay one still needs a contact at Razorpay for each editor.
- Connecting a Stripe account for payouts has a screen but no server function.
- When no editor is free, an admin assigns the request by hand.
- TypeScript runs without strict mode.

## How AI tools were used

The project started from a [Lovable](https://lovable.dev) template. After that it was built with Claude Code. I decided what to build, tested it with test accounts and checked the results.
