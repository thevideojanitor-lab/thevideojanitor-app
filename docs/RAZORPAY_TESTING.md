# Razorpay Test-Mode Checklist

## Setup
1. Razorpay Dashboard → toggle **Test Mode** (top bar).
2. Settings → API Keys → generate **Test** key pair (`rzp_test_...`).
3. Set Supabase edge-function secrets to the test values:
   - `RAZORPAY_KEY_ID=rzp_test_xxx`
   - `RAZORPAY_KEY_SECRET=xxx`
   - `RAZORPAY_WEBHOOK_SECRET=xxx` (from Dashboard → Webhooks → add endpoint
     pointing to the deployed `razorpay-webhook` function URL)
   Run: `npx supabase secrets set RAZORPAY_KEY_ID=... RAZORPAY_KEY_SECRET=... RAZORPAY_WEBHOOK_SECRET=...`
4. Frontend uses the `keyId` returned by the edge functions — no separate frontend key needed.

## Test cards (Test Mode)
- Success: `4111 1111 1111 1111`, any future expiry, any CVV, any name.
- UPI success: `success@razorpay`.
- Failure simulation: use Razorpay's documented failing test card, or trigger a
  test webhook event (below).

## INR flows to verify (work today)
- [ ] Subscribe to each plan → `subscriptions` row with `currency="INR"`, then
      `subscription.charged` webhook flips `status="active"` and sets credits.
- [ ] Buy each credit pack → `payment.captured` adds credits to the active sub.
- [ ] Cancel subscription → `status="cancelled"`.
- [ ] Failed renewal: Dashboard → Webhooks → send test `subscription.halted` for the
      sub id → `status="past_due"`, notification inserted, re-subscribe button shows.

## USD flows (blocked until activation)
- USD orders/subscriptions are created in code but Razorpay rejects live USD charges
  until **International Payments** is activated on the account.
- After activation, repeat the INR checklist as a US-region user; confirm rows store
  `currency="USD"` and amounts come from `pricing_usd` / `credit_packs_usd`.
