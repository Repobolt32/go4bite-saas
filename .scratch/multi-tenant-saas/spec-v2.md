# go4bite Multi-Tenant SaaS — Amended Spec (v2)

**Date:** 2026-12-08  
**Status:** Current design. Supersedes `spec.md` for product/business rules and build order.  
**Architecture baseline:** `spec.md` §A–§E remains valid — one codebase, one deployment, one shared database, `/<slug>` routing, `tenantDb`, A-vs-B isolation, auth model. This document changes the product/money rules and the build order, not the tenancy architecture.  
**Decision records:** `docs/adr/0001`–`0012`; `GLOSSARY.md`.

## 0. What changed since the 2026-10-30 spec

| Area | Old spec / code | Amended | ADR |
|---|---|---|---|
| Onboarding | §1.7 operator-only; public signup closed | Self-serve signup with optional assistance; guardrails: verified email/phone, one Free tenant per business phone, rate limits, 30-day draft purge, slug lock after activation | 0008 |
| Petpooja | §0.2 required; §G; P4.5 | **Deferred.** No Petpooja work in v1. §G stays as a future addendum; revisit when a restaurant asks | — |
| Subscription | §F3 Q3 manual; repo central license, UPI + WhatsApp renewal | Prepaid monthly; manual UPI + WhatsApp; operator extends expiry; 3-day grace; locked; 80% notify / 100% block; one-month plan period; no proration; no auto-debit | 0010 |
| Plans | Repo: Starter ₹999/250, Growth ₹2,999/1,000, Pro ₹6,999/unlimited | Free ₹0 (0–250), Starter ₹599 (250–500), Growth ₹999 (500–1,500), Pro ₹1,999 (1,500–3,000), Talk (3,000+, custom) | — |
| Owner cancel | Code allows cancel through `out_for_delivery` | Only at the bell: a `confirmed` order before Accept. After Accept there is no owner cancel; exits are customer cancel, auto-cancel, Unable-to-Fulfil, platform-admin force-cancel | 0004 |
| Customer cancel | Code stages 0–3 with repo math | Stage 0: before Accept — full refund, no fee. Stage 1: accepted, no rider — cancellation fee; refund = paid − fee. Stage 2: rider assigned, dormant in S1. Stage 3: dispatched, dormant in S1. The gateway fee is absorbed by the merchant, never deducted from the customer | 0002, 0003, 0012 |
| Owner/admin/auto cancel | Admin cancel charges the customer the fee; stale auto-cancel charges the fee | Full refund; no customer fee; owner bears gateway and any rider cost | 0002, 0004 |
| Cancellation fee | Flat env value, default 0; gateway fee passed to the customer | Owner setting: flat or percentage on food subtotal ex-GST; default 40%; the customer sees only this fee, GST-inclusive in v1; the merchant absorbs the gateway fee | 0002, 0012 |
| Auto-reject | Port default 30 min, floor 10; anchors on `created_at` | 30-second release window, then a 5-minute bell; auto-cancel is a full refund in stage 0; online anchor `paid_at`, COD anchor `created_at` | 0002, 0012 |
| Delivery fee / rider pay | Payout bands; free-delivery offers | Owner sets per-started-km rate; customer delivery fee = rider pay; minimum ₹20 under 2 km; no free delivery; platform takes no cut | 0005 |
| Batching | Max 2, owner-combined, delay gate | Keep. Post-dispatch cancellation is a no-op; rider finishes the survivor, then returns the cancelled food | 0006 |
| Rider offers | `preparing` / `ready` | Keep. Dispatch requires `ready` + pickup code. Pay starts at dispatch. Customer cancel before dispatch pays the rider ₹0 | 0007 |
| Unreachable | Only an owner delivery-override test reason | Pin contract; rider reports at the pin after GPS + one logged call + wait; system cancels; owner notified; COD becomes prepaid-only | 0009, 0011 |
| COD | Global env toggle; no per-customer state | Owner per-tenant toggle; no cancellation fee collectible; one COD-unreachable cancel makes the phone prepaid-only at that tenant; no strike count | 0009 |
| Settlement | Pays stages 2 and 3; pays return leg | Delivered + stage 3 only; no return-leg pay | 0003 |
| Riders | Global identity + membership, 6-digit join code, one active restaurant | Keep as the baseline; approval flow to be confirmed | — |
| Build order | P1–P6 + P4.5 Petpooja | P1 complete; P2 order path; P3 rider dispatch; new unreachable/COD slice; P4 accounts/auth + self-serve onboarding; billing slice; P5/P6 lockdown/finish | §3 |

## 1. Product model (locked)

- **SaaS infrastructure, not a marketplace.** One domain, many restaurants at `/<slug>`. No global restaurant list, no cross-restaurant cart, no platform-held order money.
- **Merchant-direct payments.** Each restaurant owns its Razorpay account; the platform's only revenue is the subscription. A tenant without payment keys can still take COD, but not online payments.
- **Per-tenant customers.** The same phone at two tenants is two `customers` rows. Customer sessions are minted per tenant; no cross-restaurant history.
- **Global riders, per-tenant memberships.** One rider account; one active restaurant at a time; settlements per restaurant.
- **Plans and billing.**
  - Free ₹0, 0–250 orders per plan period.
  - Starter ₹599, 250–500.
  - Growth ₹999, 500–1,500.
  - Pro ₹1,999, 1,500–3,000.
  - Talk: 3,000+, custom arrangements (Petpooja, custom domain, etc.).
  - Prices are ex-GST. The plan period is one month from the payment date. An upgrade starts a new period and resets usage; a renewal extends the current expiry; no proration.
  - Prepaid, manual UPI + WhatsApp. The operator extends the expiry. Three-day grace, then locked: the storefront stops taking orders, the owner cannot log in, and the login page shows the renewal card.
  - Usage counts delivered, non-refunded orders. Notify at 80% of the plan cap; block at 100% until upgrade.
  - The repo's old Starter/Growth/Pro prices and advisory overage are superseded. The `quota-no-gate` invariant is deliberately replaced by the 100% cap.
- **Onboarding.** Self-serve signup plus optional operator assistance. `provision_tenant` remains the internal provisioning primitive; the signup action calls it, never the public caller. Draft tenants are purged after 30 days; the slug locks after activation.
- **Petpooja.** Deferred. No menu mirror, no `save_order`, no POS callbacks in v1.

## 2. Policy deltas the code must implement

### 2.1 Owner bell and cancel boundary

- Online order: confirmed at payment capture; the 30-second release window anchors on `paid_at`. COD: confirmed at creation; anchor on `created_at`.
- Online capture is verified and the webhook signature checked with the **order tenant's** Razorpay credentials; a missing path tenant fails closed (S1, approval-gated).
- The free-cancel boundary is **Accept**, not the release window: before Accept, a customer cancel is a full refund (ADR-0012).
- The owner cannot accept inside the release window. After the window, the bell rings for 5 minutes.
- The owner's only cancel is **Reject** at the bell (`confirmed` → `cancelled`). Remove `cancelled` from `preparing`, `ready`, and `out_for_delivery` in the owner transition map.
- After Accept, the exits are customer cancel, auto-cancel of a stale unassigned order, Unable-to-Fulfil, and platform-admin force-cancel. UTF is audited, full refund, owner bears gateway + rider, and is available only after Accept and before Dispatch (ADR-0004).

### 2.2 Customer cancellation stages

- Stage 0: before the owner accepts (release window and bell). No cancellation fee; full refund; delivery refunded (no rider yet).
- Stage 1: accepted, no rider assigned. Cancellation fee; refund = amount paid − fee; delivery refunded.
- Stage 2: rider assigned, not dispatched (dormant in S1). Fee; delivery refunded; rider paid ₹0.
- Stage 3: dispatched (dormant in S1). Fee; delivery fee deducted from the refund and paid to the rider once; no return-leg pay; return obligation applies; no penalty if the return is unconfirmed after 2 hours; the owner can file a penalty within 7 days.
- The gateway fee is never passed to the customer: the merchant absorbs it on every stage.
- COD: no money collected; no refund; the cancellation fee cannot be collected in v1; the owner bears it.

### 2.3 Owner/admin/auto cancellation

- Full refund, no customer cancellation fee. The owner bears the gateway fee and any rider cost.
- Auto-cancel covers: auto-reject after the 5-minute bell (stage 0), abandoned unpaid online orders, and stale unassigned `preparing`/`ready` orders (an accepted order, but the owner's failure). All are full refunds; the owner bears the gateway fee.
- Admin cancel (owner dashboard) is not a customer cancellation; it must not charge the customer. The platform-admin force-cancel is a separate audited action.

### 2.4 Cancellation fee

- Owner setting: `flat` or `percentage`; percentage is applied to the food subtotal excluding GST; default 40%.
- The fee is capped so it cannot exceed the food subtotal; a flat fee is clamped by the order total. The existing flat `cancellation_fee` column is replaced by type + value (or mapped on migration).
- The customer-facing preview shows exactly what will be deducted and what will be refunded, before the customer confirms; the order page shows the same amounts afterwards.
- The fee is the only deduction the customer sees. It is a single rupee amount, treated as GST-inclusive in v1; no GST line is shown or split. The merchant's accountant handles remittance; revisit post-MVP (ADR-0012).

### 2.5 Auto-reject

- Timeline: confirm → 30-second release window → 5-minute bell → auto-cancel with a full refund (stage 0).
- Online anchor `paid_at`; COD anchor `created_at`.
- The bell stops on Accept or Reject.
- The port's 30-minute default/10-minute floor is superseded; the 5-minute window is fixed in v1.

### 2.6 Delivery fee and rider pay

- Owner sets a per-started-km rate in Settings. Customer delivery fee = `ceil(distance_km) × rate`; minimum ₹20 under 2 km.
- The rider's pay equals the delivery fee; the platform takes no cut.
- No free-delivery offers in v1; the repo's free-delivery path is disabled.
- The owner prices the rate knowing the return leg is unpaid.

### 2.7 Batching

- Max 2 orders, owner-combined. The delay gate stays: `batched_eta <= solo_eta + 10 min` and `<= promise`.
- A real 2-stop Google route is required; stop 1 before stop 2.
- Per-stop pay, no trip discount, no dead-mile pay.
- Pre-dispatch cancellation dissolves the batch and restores the survivor's solo pay/ETA. Post-dispatch cancellation changes nothing; the rider finishes the survivor, then returns the cancelled food; the return timer starts after the survivor is delivered.

### 2.8 Rider offers and dispatch

- Riders see and accept `preparing` or `ready` orders.
- Dispatch requires `ready` + pickup code. Pay starts at dispatch.
- Customer cancel before dispatch pays the rider ₹0; owner Unable-to-Fulfil pays the delivery fee at the owner's expense.
- The rider sees the customer's phone only after accept and only while the order is active; offers/history do not. No masking.

### 2.9 Customer-unreachable

- The delivery contract is the pin the customer dropped at checkout. No redirects; the rider stays at the pin.
- The rider taps "call customer" at the pin; the app checks fresh GPS, logs the call, and starts the wait (5 minutes single; batch: second call after the other stop).
- The "can't reach" tap is a report, not a cancellation. The system cancels after the wait unless the customer is marked reached or the owner overrides (prepaid only). The owner is notified, not asked.
- Prepaid refund: total − cancellation fee − delivery fee (the merchant absorbs the gateway fee). COD: no refund; the owner bears food + rider; the phone becomes prepaid-only at that tenant.
- Dispute check: the customer's phone log; a confirmed fake means no rider pay, penalty, removal from the tenant, platform suspension for repeats; the customer's flag/refund is corrected.
- Batch: ADR-0011.

### 2.10 COD

- Per-tenant owner toggle; no cancellation fee collectible; no gateway fee.
- One customer-caused COD-unreachable cancel makes the phone prepaid-only at that tenant. No 30-day count.
- The owner can reset the flag from the customer list; the owner can turn COD off for the tenant.

### 2.11 Settlement and returns

- Settlement pays delivered orders + stage-3 cancelled orders. Stage 2 and return legs are not paid.
- Returns: the rider must return the food; unconfirmed return auto-closes after 2 hours with no penalty; the owner can file a penalty within 7 days with evidence.

### 2.12 Billing and plans

- Tenant-local plan fields: `plan_id`, `plan_started_at`, `plan_expiry`, usage derived from orders. No central license DB.
- Manual UPI + WhatsApp renewal; the operator extends the expiry. Three-day grace, then locked.
- 80/100 cap on delivered, non-refunded orders per plan period; the checkout/order creation checks the cap and refuses at 100%.
- The plan page shows usage, renewal links, and the 80% notice.
- The old `getMonthlyUsage` (advisory, IST calendar month) is replaced by the plan-period meter.

### 2.13 Onboarding

- Public self-serve signup: verified email/phone, one Free tenant per business phone, rate limits, slug validation, 30-day draft purge, slug lock after activation.
- The signup creates the restaurant + owner account + membership + settings + starter menu in one `provision_tenant` call.
- The owner can edit settings later; operator assistance is optional.
- The platform-admin surface can stay a reserved path in v1.

### 2.14 Petpooja

- Deferred; no v1 work. The old §G and `pos_*` tables are not part of this build. Revisit only when a restaurant needs it.

## 3. Build order v2

| Slice | Content | Old phase |
|---|---|---|
| **S1 Order path + cancellation before rider** | M4 order-graph tenancy; tenant-scoped checkout; per-tenant online payment capture/webhook (approval-gated); owner bell/accept/reject; stage 0/1 customer cancel (before/after Accept); owner/admin/auto full refund; cancellation fee settings; customer-visible deduction; A-vs-B order/cancel tests | P2 |
| **S2 Rider dispatch + stages 2/3** | M5 rider memberships; offers; accept; pickup code; dispatch; delivery; stage 2/3; rider pay once; settlement; returns | P3 |
| **S3 Unreachable + COD** | `lib/unreachable` module; pin/GPS/call/wait; system cancel; COD prepaid-only; batch unreachable | new |
| **S4 Accounts/auth + self-serve onboarding** | M6/M7 accounts, memberships, platform admins; tenant-asserted owner/rider/customer sessions; signup; `provision_tenant`; webhook/payment per tenant | P4 + 0008 |
| **S5 Billing and plans** | Tenant-local plan fields; manual UPI/WhatsApp; grace/lock; 80/100 cap; plan page | 0010 |
| **S6 Lockdown and finish** | M8/M9 RLS + NOT NULL; static gate R4–R10; audit; branding/PWA; E2E; approval-gated cleanup | P5/P6 |

Petpooja P4.5 is removed. S1 is the first vertical slice; its plan is `slice-01-order-cancellation.md`.

Order rationale: S1 proves the order graph and the money policy before riders, unreachable, billing, or onboarding. S4/S5 can move earlier if launch needs the commercial flow, but the order path must be tenant-correct first.

## 4. First slice

`slice-01-order-cancellation.md`. Scope: two tenants, one order each, owner bell, customer cancel before/after Accept, per-tenant online payment capture, owner/admin/auto full refund, customer-visible deduction. No rider, no dispatch, no unreachable, no batching, no billing, no onboarding, no Petpooja.

## 5. Open items and notes

- **Rider membership approval:** the old spec §D5 join-code flow (owner generates a short-lived code; rider redeems; one active restaurant) is the baseline. Confirm the approval UX during S2.
- **Platform admin surface:** reserved path in v1 (old §F3 Q2); minimal tenant/plan/force-cancel surface.
- **Petpooja:** deferred; no `pos_*` tables in v1.
- **GST on the cancellation fee:** resolved for v1 — the fee is a single GST-inclusive amount shown to the customer; no split, no GST line (ADR-0012). Revisit with a CA post-MVP.
- **Ticket numbering:** one issues directory per feature, continuous numbering across slices (`.scratch/multi-tenant-saas/issues/`).
- **Unreachable cron cadence:** minute-level; reuse the `recover-refunds` route pattern; deployment needs pg_cron or a minute-capable scheduler.
- **Data:** fresh fork, no data migration; the old §0.2 DB reset decision stands.
- **Approval-required files:** `src/lib/auth.ts`, `src/lib/jwtSecrets.ts`, `src/app/actions/authActions.ts`, tenant/auth logic in `src/proxy.ts`, `src/lib/supabaseAdmin.ts`, and the Razorpay/webhook/payment-settings surface. S1 does not touch the auth files: the owner tenant is asserted at the action boundary only. S1 **does** touch `src/lib/razorpay.ts`, `src/lib/razorpayCredentials.ts`, and `src/app/api/webhook/razorpay/**` for per-tenant online capture — explicit approval is required before that ticket starts. If either boundary proves impossible, stop and ask.
- **No code until explicitly requested.**

## 6. Verification

Every slice: `npm run lint` + `npm run typecheck` + touched tests; `npm run build` for behavior changes; `npm run verify:static` for tenant scoping; A-vs-B integration tests for every tenant-scoped surface. No live deployment probes; use localhost + throwaway Supabase + Razorpay test keys. The old spec §E test plan remains the baseline; add the new cancellation/COD/unreachable cases.
