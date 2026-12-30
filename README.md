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
```

## Where to look first

1. **Taking credits safely:** `deduct_credits` in [`011_security_hardening_and_realtime.sql`](supabase/migrations/011_security_hardening_and_realtime.sql). Checking and lowering the balance is one SQL statement, so two clicks at the same moment cannot spend the same credits.
2. **Starting a subscription:** [`create-razorpay-subscription`](supabase/functions/create-razorpay-subscription/index.ts). The browser only names a plan. The price comes from a settings table, and a plan that already exists at Razorpay is used again.
3. **A sign-up bug and its fix:** [`009_reclaim_orphaned_email_rows.sql`](supabase/migrations/009_reclaim_orphaned_email_rows.sql). Some Google sign-ups got stuck while choosing a role. The comment explains the cause.
4. **The price calculator:** [`calculator.ts`](src/lib/calculator.ts) and [its tests](src/lib/calculator.test.ts). Small functions without side effects, kept apart from the page that shows them.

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

The tests cover small parts of the web app: the price calculator, status labels, the theme and shared page parts. They are not a full test of the product.

## Not finished

- The second half of a job (deliver, approve, pay the editor) has screens but does not work from start to finish yet.
- Connecting a Stripe account for payouts has a screen but no server function.
- When no editor is free, an admin assigns the request by hand.
- An empty database cannot be set up from the migrations alone yet, because one function was made in the Supabase dashboard.
- TypeScript runs without strict mode.

## How AI tools were used

The project started from a [Lovable](https://lovable.dev) template. After that it was built with Claude Code. I decided what to build, tested it with test accounts and checked the results.
