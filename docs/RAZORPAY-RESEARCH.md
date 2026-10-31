# Razorpay Payment System — Research & References

Date: 2026-09-30
Sources: Context7 (`/razorpay/razorpay-node` official SDK, 887 snippets), razorpay.com/docs, RBI Master Directions.

---

## 1. Standard Checkout Flow (the one we use)

```
1. Server  → orders.create({ amount (paise), currency, receipt, payment_capture })
             persist razorpay_order_id + amount in DB BEFORE returning to client
2. Client  → load https://checkout.razorpay.com/v1/checkout.js
             new Razorpay({ key, order_id, handler, prefill, theme }).open()
             (rzp.open() must fire from a user click — popup blockers)
3. Browser → handler(response) returns:
             { razorpay_payment_id, razorpay_order_id, razorpay_signature }
             → POST all three to server
4. Server  → verify signature (mandatory, see §2) → fulfil order
5. Webhook → payment.captured is the asynchronous source of truth
```

- `handler` (SPA/React) vs `callback_url` (server-rendered only). **Use `handler`** — callback_url bypasses the handler and delays client-side status.
- Amount/currency in Checkout options must match the Order exactly (subunits/paise), else error.
- Checkout options: `key`, `amount`, `currency`, `name`, `order_id`, `prefill.contact` (with `+91` country code — conversion win), `theme.color`, `modal.ondismiss`/`confirm_close`, `retry.enabled/max_count`, `timeout`, `config.display` (filter/hide payment methods).

## 2. Signature Verification (two distinct cases)

| Case | Payload | Secret | Helper |
|------|---------|--------|--------|
| Checkout success | `order_id + "\|" + payment_id` | `RAZORPAY_KEY_SECRET` | `validatePaymentVerification({order_id, payment_id}, sig, secret)` |
| Webhook | **raw request body** (unparsed) | `RAZORPAY_WEBHOOK_SECRET` | `validateWebhookSignature(rawBody, x-razorpay-signature, secret)` |

Both from `razorpay/dist/utils/razorpay-utils` — HMAC-SHA256 hex digest.

Hard rules from docs:
1. **Look up the order in YOUR DB** and verify using your stored `razorpay_order_id` — never an order_id taken from the request. Prevents spoofed order_id passing verification.
2. Signature mismatch → reject entirely. Do not fulfil, do not retry, do not treat as genuine.
3. Webhook raw body: Next.js route handler must `await req.text()` before JSON.parse.
4. **A valid signature only proves the payload came from Razorpay — not that money was captured for the right amount.** Fetch the provider payment (`payments.fetch`) and compare `status === 'captured'` + amount before marking paid. (Already implemented: `src/lib/paymentVerify.ts` — provider-truth check.)

## 3. Payment Lifecycle & Capture

```
created → authorized → captured → refunded
              ↓
           failed
```

- `authorized` = funds approved/held, not yet settled. `captured: true` + `status: "captured"` = money captured.
- Capture settings on `orders.create`:
  ```js
  payment: {
    capture: "automatic" | "manual",
    capture_options: { automatic_expiry_period, manual_expiry_period, refund_speed: "optimum"|"normal" }
  }
  ```
  Automatic capture = simpler; manual requires calling capture API before expiry.
- Amounts are integers in paise. `payment.amount` is gross; `amount_refunded` reduces it.

## 4. API Surface (Node SDK)

```js
const razorpay = new Razorpay({ key_id, key_secret });

// Orders
razorpay.orders.create({ amount, currency, receipt, notes, payment })
razorpay.orders.fetch(orderId)
razorpay.orders.fetchPayments(orderId)

// Payments
razorpay.payments.fetch(paymentId)
razorpay.payments.refund(paymentId, { amount, notes })     // partial or full
razorpay.payments.fetchMultipleRefund(paymentId, options)

// Refunds
razorpay.refunds.all({ from, to, count, skip })

// Webhooks (dashboard is the normal setup path)
razorpay.webhooks.create({ url, secret, events }, accountId)
```

Webhook events to subscribe: `payment.authorized`, `payment.captured`, `payment.failed`, `refund.created`, `refund.failed`, `payment.dispute.created`.

## 5. Webhook Payload Shape

```json
{
  "entity": "event",
  "event": "payment.captured",
  "contains": ["payment"],
  "payload": { "payment": { "entity": {
    "id": "pay_...", "amount": 2244, "currency": "INR",
    "status": "captured", "order_id": "order_...",
    "captured": true, "method": "card", "fee": 45, "tax": 0,
    "notes": {...}, "created_at": 1651722469
  }}}
}
```

Header: `x-razorpay-signature`. Idempotency required — webhook + client verify can race/duplicate.

## 6. Money Flow Models (feasibility for our use case)

| Model | Money path | Compliance burden | Verdict |
|-------|-----------|-------------------|---------|
| **A: Own Razorpay account per restaurant** | Customer → restaurant's Razorpay → restaurant's bank (T+1/T+2) | None — we're software, not touching funds | **CHOSEN** |
| B: Razorpay Technology Partner split | Accepted on resto account → auto-split platform fee to us | Razorpay `platforms_marketplaces` partner approval | Future: v2 auto-commission |
| C: Platform collects (Zomato model) | Through us → restaurant | RBI PA license: ₹15cr net-worth at application → ₹25cr by yr 3, escrow, KYC/CDD, FIU-IND; Razorpay Route gated (FY25/FY26 turnover >₹40L + payer-payee transparency declaration; deadline 2025-12-31 passed) | Rejected |

Key regulatory facts (RBI Master Direction, 2025-09-15):
- "A PA business shall not carry out marketplace business" — marketplace and money-handling must be separate entities.
- Route accounts non-compliant by 2025-12-31 had Route disabled 2026-01-01; all funds settle to primary account, manual transfers required.
- Model A sidesteps all of this: each restaurant is Razorpay's own merchant; we never hold funds.

## 7. Multi-Tenant Requirements (v2 platform — binding constraint)

**No default single-restaurant assumptions anywhere in the payment layer.**

- Credentials resolve per tenant, not from one global env pair:
  - v2: keys stored per restaurant (DB row / per-tenant config), resolved at order-creation time.
  - Template deploys: still env-driven (`NEXT_PUBLIC_RESTO_*` convention) — env provides *the* tenant's keys, code never hardcodes "Restaurant X".
- Every Razorpay call (create order, fetch payment, refund) must use the keys of the restaurant that owns the order.
- Webhook: single endpoint must derive tenant from `order_id`/`receipt` → look up order → use that tenant's webhook secret for verification (per-tenant webhook secrets if tenants have separate Razorpay accounts; one dashboard webhook per Razorpay account).
- `receipt` field carries our order reference → tenant traceable without trusting request payloads.
- Commission/collection: Model A = money never touches us; commission invoiced separately (or Model B split in v2).
- Template-DRIFT tests remain gates: no restaurant-specific strings in code/migrations.

## 8. Current Codebase Inventory (as-is)

| File | Role |
|------|------|
| `src/lib/razorpay.ts` | Single global client from `RAZORPAY_KEY_ID`/`SECRET` env; throws at module scope if missing (callers lazy-import) |
| `src/lib/paymentVerify.ts` | Provider-truth: `verifyProviderCapture` (fetch + status + exact paise), `classifyPaymentDivergence` (orphan sweep) |
| `src/app/actions/orderActions.ts` | `generateRazorpayOrder` (idempotent, race-guarded, Razorpay-authoritative amount), `verifyPaymentSignature` (SDK verify → DB lookup → provider capture check → amount mismatch ⇒ `requires_refund`) |
| `src/app/api/webhook/razorpay/route.ts` | Webhook receiver |
| `src/app/actions/ownerActions.ts` | Refunds: `payments.fetch` → `payments.refund` with claim/rollback; auto-refund grace window |
| `src/app/api/cron/reconcile-payments` | Provider-vs-DB divergence sweep |
| `src/app/api/cron/recover-refunds` | Stuck `requires_refund` recovery |

Gap vs research: `src/lib/razorpay.ts` assumes **one global key pair** — violates §7. Refactor to tenant-resolved credentials is the core v2-facing change even for single-restaurant deploys (resolve per-request instead of module-scope singleton).

## 9. Env Vars

```
RAZORPAY_KEY_ID=rzp_test_...        # or live
RAZORPAY_KEY_SECRET=...
RAZORPAY_WEBHOOK_SECRET=...         # separate secret from Dashboard webhook config
```

Test keys: UPI QR scans won't work (logged warning already exists in `generateRazorpayOrder`).

## 10. References

- Razorpay Node SDK (Context7): `/razorpay/razorpay-node`
  - `documents/paymentVerfication.md` — validatePaymentVerification + validateWebhookSignature
  - `documents/webhook.md`, `documents/payment.md`, `documents/refund.md`, `documents/order.md`
  - `lib/utils/razorpay-utils.js` — HMAC payload formulas
  - `lib/types/payments.d.ts`, `lib/types/orders.d.ts`
- Standard Checkout integration steps: https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/integration-steps
- Standard Checkout guide (handler vs callback, options reference): https://razorpay.com/docs/developer-tools/integrations/standard-checkout
- Checkout troubleshooting (modal.ondismiss): https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/troubleshooting-faqs
- Route (split payments): https://razorpay.com/docs/payments/route/ + FAQs https://razorpay.com/docs/payments/route/faqs
- Technology Partner / Control of Funds: https://razorpay.com/docs/partners/technology-partners/control-of-funds/
- RBI Master Direction on Regulation of Payment Aggregators (2025-09-15): https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=12896
- Project skill: `.agents/skills/razorpay/SKILL.md`
