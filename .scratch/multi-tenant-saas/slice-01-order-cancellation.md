# Slice 01 — Order path + cancellation before rider

**Date:** 2026-12-09 (code facts verified against `sync/upstream-2026-12-09`, HEAD `1e3e3da`)
**Status:** Ready — blockers resolved (ADR-0012); tickets published to `.scratch/multi-tenant-saas/issues/`.
**Parent:** `spec-v2.md` §3 S1. Replaces the P2 entry in `spec.md` §9 for this scope; the tenancy architecture in `spec.md` §A–§E still applies.
**Decisions:** ADR-0001 (merchant-direct payments), ADR-0002 (cancellation stages/fees, amended by ADR-0012), ADR-0003 (settlement), ADR-0004 (owner bell / Unable-to-Fulfil), ADR-0012 (free cancel until Accept; one customer-visible deduction; GST-inclusive fee in v1), ADR-0008 (onboarding — not built here), ADR-0010 (billing — not built here).
**Upstream sync:** `docs/upstream-sync.md` Wave 1 (committed in `f3df7c3`) ports `orders.paid_at` and the release window from `source/main`. Tickets 04, 07, and 08 consume those ports; the ported gateway-fee pass-through is replaced by the merchant-absorbed rule in ADR-0012.

## 1. Goal

Prove the order graph is tenant-correct and the cancellation money rules are right **before** riders, unreachable, batching, billing, or onboarding exist.

Demo at the end of the slice:

1. Tenant A and tenant B each have a menu, settings, payment credentials, and a customer order.
2. An order placed at `/<slug-a>` carries only A's `restaurant_id`, items, settings, tax, and totals. B sees nothing. The same phone at B is a different customer.
3. An online order at B is verified and captured under **B's** Razorpay credentials (webhook and callback), stored `paid_at` by the server, releasable at `paid_at + 30 s`, rings the owner bell, and is auto-cancelled with a **full refund** if not accepted within 5 minutes.
4. A customer cancel **before Accept** (stage 0) is a **full refund**. A customer cancel **after Accept, before any rider** (stage 1) refunds the paid amount minus the cancellation fee. The customer sees exactly one deduction — the fee; the merchant absorbs the gateway fee.
5. Owner reject at the bell, owner Unable-to-Fulfil after Accept, and dashboard/admin cancel before Accept produce a **full refund** with no customer fee. After Accept there is no raw owner cancel.
6. Every refund is executed against the order tenant's Razorpay credentials.
7. The cancel confirmation shows the exact deduction and the refund amount before the customer confirms.

Definition of done: the A-vs-B scenarios below pass on localhost + throwaway Supabase + Razorpay test keys, the payment/webhook approval was recorded before ticket 03 started, and the gate commands in §7 are green.

## 2. In scope

- M4: `restaurant_id` on the order graph; `tenantDb` handles order tables and the tenant-aware order RPC; per-tenant customer identity and idempotency.
- Tenant-scoped storefront checkout and order read path, failing closed when the path tenant cannot be resolved.
- Per-tenant online payment capture: customer callback verification and webhook verification with the order tenant's credentials (approval-gated).
- Order lifecycle `created → confirmed → preparing → ready` plus `cancelled`.
- Owner bell: 30-second release, 5-minute accept/reject window, accept refused after the bell.
- Customer cancel before and after Accept (stages 0 and 1).
- Owner reject at the bell, owner Unable-to-Fulfil after Accept, dashboard/admin cancel before Accept.
- Auto-cancel of stale unaccepted orders (full refund) and stale accepted unassigned orders (full refund, no fee).
- Cancellation policy setting (flat or percentage, default 40%).
- Customer-visible deduction: the cancel confirmation states the fee and the refund before confirming; no gateway-fee line.
- Refund attribution: the customer is charged the cancellation fee only; the merchant absorbs the gateway fee. Owner/admin/auto cancels are full refunds.
- A-vs-B isolation tests for orders, cancels, refunds, payment verification, and webhook routing.

## 3. Out of scope

- Riders, rider memberships, offers, dispatch, pickup code, delivery, stage 2/3 settlement, returns (S2).
- Customer-unreachable, COD prepaid-only flag, COD runtime rules beyond creating COD orders (S3).
- Accounts/auth minting, self-serve signup, `provision_tenant` (S4). S1 uses the existing owner session and the path tenant; it does not redesign auth.
- Plans, usage caps, grace/lock, renewal UI (S5). S1 must not turn billing on.
- Batching (S2 rules; the columns stay untouched).
- Per-tenant delivery-fee slab configuration. Delivery-fee **slab values** remain deployment-global in S1; only the route origin, delivery-enabled/radius, and tenant settings reads become tenant-scoped.
- Platform-admin force-cancel UI and audit surface.
- Petpooja, POS callbacks.
- RLS/NOT NULL lockdown, static-gate expansion beyond the S1 surfaces, branding/PWA, E2E suite (S6).
- Splitting GST out of the cancellation fee: v1 treats the fee as one GST-inclusive amount (ADR-0012).

## 4. Current code facts this slice must respect

Verified in the working tree on 2026-12-09.

| Area | Fact | Consequence |
|---|---|---|
| `orders.restaurant_id` | Exists, **nullable**; checkout already writes it and owner accept already filters by it. | Keep writing it on every path; null is a bug; NOT NULL is S6. |
| `order_items`, `payments`, `customers` | No `restaurant_id`; `customers.phone` is globally unique and the order-insert trigger upserts by phone only. | Add tenant columns; replace customer uniqueness/upsert with `(restaurant_id, phone)`; scope child reads by parent order. |
| `tenantDb` | Union is catalog/settings only; `TENANT_RPCS` empty. | Add order tables; add the tenant-aware `create_order_with_items` to the RPC set after its signature changes. |
| Order creation RPC | No tenant parameter; `restaurant_id` comes from the payload, nullable and unvalidated; idempotency key is globally unique and replay lookups are unscoped. | Pass the server tenant, reject missing/mismatched payload tenancy, make idempotency unique per tenant. |
| Checkout tenant resolution | `resolveOrderTenantId` falls back to `getDeploymentTenantId()` on a missing slug header and on header-read errors; pricing swallows other errors and continues with a null tenant. | Slug checkout must fail closed; deployment fallback is apex-only. |
| Checkout pricing reads | Menu items, offers, legacy `restaurant_settings` id=1, global `app_settings`, and restaurant coordinates are read unscoped. | Scope menu, offers, tenant settings, tax, and coordinates to the order tenant; delivery slabs stay deployment-global in S1. |
| Stage resolver | Anchors on `paid_at`/`created_at` + 30 s; `CancelStageInput` has no `accepted_at`. | Stage 0 = not accepted; stage 1 = accepted, no rider; stages 2/3 stay dormant in S1. |
| Cancellation fee setting | One flat `cancellation_fee` number; env default **0**; no type column. | Add flat/percentage type + value; code default becomes percentage 40; fee is GST-inclusive in v1. |
| Cancellation math | Flat fee applies at stages 1–2 regardless of actor; gateway fee is netted for customer cancels at every stage including 0. | Fee applies only to customer-caused cancels; gateway fee is never deducted; owner/admin/auto/UTF are full refunds. |
| `orders.cancellation_fee_amount` | Does not exist; only `cancellation_stage` and `cancellation_refund_amount` are stored. | Add the audit column; preview and stored refund must agree. |
| Owner accept | Already tenant-scoped, enforces the 30-second release gate, reads tenant settings via `tenantDb`, writes `accepted_at`, uses a conditional update; there is no upper time bound. | Keep as regression; add the 5-minute accept cutoff. |
| Owner reject | No reject action and no reject UI; bell surfaces expose Accept and Dismiss only. | Add Reject with a required reason, owner attribution, and full refund. |
| Generic dashboard cancel | `updateOrderStatus` can cancel from `confirmed`/`preparing`/`ready`/`out_for_delivery`, writes admin attribution, reason optional, applies the cancellation fee at stage 1; no UI caller. | Restrict to pre-Accept; make it a full refund; post-Accept exits are UTF only; demo at action level. |
| Post-accept transitions | Transition map still allows `cancelled` from `preparing`/`ready`/`out_for_delivery`; no UTF action or audit columns exist. | Remove raw post-Accept cancels; add audited UTF. |
| Refund execution | `refundExecution` / `refundRecovery` / webhook paths already select and pass `cancelled_by` and the provider fee; the helper nets the gateway fee for customer cancels at every stage. | Stop passing/netting the gateway fee; execute the stored amount as-is. |
| Auto-cancel | Latest function anchors on `created_at`, uses per-tenant `auto_reject_minutes` (default 30, floor 10), full refund at stage 0, but subtracts the flat fee for stale `preparing`/`ready`. | Anchor on `COALESCE(paid_at, created_at) + 30 s + 5 min`; fixed 5 minutes; every auto-cancel path is a full refund. |
| Read paths | Cancel preview and phone order list have no tenant predicate; apex tracking skips the tenant check when no slug header is present. | Scope preview/list by order or path tenant; slug tracking already checks; apex remains the deployment bridge. |
| Credentials and webhook | Refund execution resolves credentials by order tenant, but `resolveRazorpayCredentials` rejects any tenant that is not the deployment tenant; the webhook verifies with the deployment secret and passes no expected tenant. | Tenant B cannot take an online payment today. Ticket 03 fixes this under explicit approval. |
| `paid_at` | Exists; written server-side by client verification, webhook, and reconciliation. | Keep as the release anchor only; Accept is the fee boundary. |
| Auto-cancel schedule | The `pg_cron` job already runs every 30 seconds. | Reuse it; do not add a scheduler. |

## 5. Tickets

Published one file per ticket at `.scratch/multi-tenant-saas/issues/NN-<slug>.md`. Status values in the tracker: `ready-for-agent` / `doing` / `blocked` / `review` / `done`. Numbering is continuous across slices; S2 starts at 11.

### 01 — Tenant-owned order graph

**Blocked by:** none

**Work**
- Migration (restaurant-neutral): add `restaurant_id uuid REFERENCES restaurants(id)` and an index to `order_items`, `payments`, `customers`; backfill items/payments from the parent order and customers from the unambiguous parent tenant.
- Replace the global `customers.phone` unique with `(restaurant_id, phone)`; rewrite the order-insert customer upsert trigger to use the order's tenant.
- Extend `create_order_with_items` with a server tenant argument (`p_restaurant_id`); reject a missing tenant or a payload `restaurant_id` that disagrees with it; insert child rows with that tenant.
- Replace the global `orders.idempotency_key` unique with `(restaurant_id, idempotency_key)`; scope the RPC replay lookups.
- Add `orders`, `order_items`, `payments`, `customers` to `TenantTable`/`TENANT_TABLES`; add the tenant-aware `create_order_with_items` to `TENANT_RPCS`.
- Regenerate `src/types/database.types.ts`.

**Acceptance**
- Order creation without a resolved tenant is refused.
- A payload tenant that disagrees with the request tenant is refused.
- `tenantDb(tenantA)` cannot read tenant B's order, item, payment, or customer rows.
- The same idempotency key at A and B creates one order each; a replay in the same tenant returns the same order.
- `npm run db:types` diff is limited to the new columns/indexes/type regeneration.
- Do not enable the static gate for order tables yet; that is ticket 09.

### 02 — Tenant-scoped checkout and per-tenant customer identity

**Blocked by:** 01

**Work**
- Slug checkout fails closed when the path tenant cannot be resolved; remove the deployment fallback from the slug path.
- Scope menu items, offers, tenant settings (use `restaurant_settings_v2` rather than legacy id=1), tax profile, and restaurant coordinates to the order tenant. Delivery-slab values remain deployment-global in S1.
- Pass the server tenant into `create_order_with_items`; reject body/query `restaurant_id` or `slug` overrides.
- Customer identity is per tenant: `customers` rows are `(restaurant_id, phone)`; an existing phone at another tenant is a different row.
- Idempotency key is per tenant; the app-side replay pre-check is tenant-scoped.
- COD orders are created as `confirmed`; online orders as `created` until capture, then `confirmed` with `paid_at = capture time`.
- Scope `getCancelPreview`, `getOrdersByPhone`, and the order read/track path by the path/order tenant; an order id from tenant B is "not found" under A.

**Acceptance**
- Same phone orders at A and B → two orders, two customer rows, no cross-read.
- Forging a body/query `restaurant_id` or `slug` does not change the tenant.
- A catalog item from B cannot be ordered at A (rejected, not priced).
- The same idempotency key at A and B creates independent orders; a replay within a tenant returns that tenant's order.
- A missing tenant on a slug-routed checkout fails closed rather than using the deployment tenant.
- The delivery-slab limitation is recorded in the ticket outcome.

### 03 — Per-tenant online payment capture (approval-gated)

**Blocked by:** 01, 02

**Work**
- Resolve verifying credentials from the order tenant alone; env credentials apply only to the deployment tenant.
- Verify the customer payment callback with the order tenant's key secret; do not accept a signature verified with another tenant's keys.
- In the webhook, identify the tenant from the Razorpay order/payment id **before** side effects, resolve that tenant's webhook secret, verify the signature, and pass the expected tenant into processing. Never mutate state before signature verification.
- Reject unknown orders, tenant mismatches, and bad signatures without state change.
- Preserve the server-written `paid_at` on capture.
- **Stop and obtain explicit approval before editing the named payment/webhook files.**

**Acceptance**
- Approval is recorded in the ticket before work starts.
- B's payment verifies under B's keys and sets the order paid and confirmed with `paid_at`.
- A's webhook secret cannot verify B's event; a bad signature is rejected with no state change.
- An event for an unknown order makes no state change.
- No auth-module edits are required.

### 04 — Owner bell: accept window and reject

**Blocked by:** 02, 03

**Work**
- Keep the existing tenant-scoped accept, 30-second release gate, tenant settings read, `accepted_at`, and conditional update.
- Add the 5-minute upper bound: accept after the bell is refused; the order is left for auto-cancel.
- Add `ownerRejectOrder(orderId, reason)`: only `confirmed`, reason required (short reason list), `cancelled_by = 'owner'`, full refund, COD with nothing to refund.
- Add Reject to the web bell and the Electron popup; Dismiss must not change order state.
- Assert the owner session tenant matches the path/order tenant at the action boundary.
- Keep accept/reject conditional so a concurrent accept, reject, or auto-cancel has one winner.

**Acceptance**
- Accept inside 30 s is refused with a clear message; after the window it succeeds.
- Accept after 5 minutes is refused.
- Reject requires a reason, records owner attribution, and refunds in full (online); COD has nothing to refund.
- Dismiss leaves the order unchanged.
- Cross-tenant accept/reject reports not found.
- A concurrent accept and reject yields one winner and one "state changed" response.

### 05 — Owner cancellation policy setting

**Blocked by:** 01

**Work**
- Migration: add `restaurant_settings_v2.cancellation_fee_type` (`flat`/`percentage`, default `percentage`) and `orders.cancellation_fee_amount` for audit.
- Replace `loadCancellationFee` with `loadCancellationPolicy(restaurantId): { type: 'flat' | 'percentage'; value: number }`; fail-open to `{ percentage, 40 }`.
- Settings form: type selector + value; percentage hint "of food subtotal excluding GST", max 100; flat value clamped by the order total.
- `computeCancellationRefund` accepts the policy:
  - percentage: `fee = clamp(discounted food subtotal × value / 100, 0, food subtotal)`;
  - flat: `fee = clamp(value, 0, total)`;
  - stage 0 always `fee = 0`.
- Store the applied fee on the order (`cancellation_fee_amount`) for audit and owner overview. The fee is a single rupee amount, treated as GST-inclusive in v1; no GST line or split (ADR-0012).
- Customer cancel preview and the actual cancel call use the same function.
- The preview shows exactly what will be deducted and what will be refunded ("₹X fee will be deducted; you'll be refunded ₹Y"), with no gateway-fee line; the order page shows the same amounts after cancellation.

**Acceptance**
- Default policy on a fresh tenant is 40% of food ex-GST.
- Percentage 100 is capped at the food subtotal, never the delivery fee or total.
- Flat is capped at the order total.
- Stage 0 always charges zero.
- The preview, stored fee, stored refund, and applied refund are the same number.
- Settings round-trip the type and value for the tenant.

### 06 — Post-accept exits: Unable-to-Fulfil only

**Blocked by:** 04

**Work**
- Add `ownerUnableToFulfil(orderId, reason)` for accepted `preparing`/`ready` orders with no rider.
- Writes `cancelled_by = 'owner'`, `cancel_reason = 'unable_to_fulfil: …'`, plus audit fields (`utf_at`, `utf_by`, `utf_reason`); full refund; owner bears gateway.
- UI: a secondary, confirm-twice action with a reason; never a one-tap cancel.
- Remove `cancelled` from `preparing`, `ready`, and `out_for_delivery` in `VALID_ORDER_TRANSITIONS`; pre-Accept dashboard/admin cancel remains a full refund.
- Owner platform-admin force-cancel stays out of S1.

**Acceptance**
- UTF before Accept is refused (use Reject); UTF after `ready` (no rider) succeeds.
- UTF produces a full refund and an audit row.
- The generic admin transition map no longer offers `cancelled` from `preparing`/`ready`/`out_for_delivery`.
- Platform-admin force-cancel is unavailable in this slice.

### 07 — Cancellation money: free until Accept, gateway absorbed

**Blocked by:** 04, 05

**Work**
- Add `acceptedAt` to `resolveCancelStage`: stage 0 = not accepted; stage 1 = accepted, no rider. Stages 2/3 remain dormant in S1 but the resolver stays. Never a client timestamp.
- Customer cancel reads `accepted_at`; admin/dashboard cancel passes `paid_at`, `payment_method`, and `accepted_at` into the same calculation.
- The cancellation fee applies only when `cancelled_by = 'customer'`. Owner reject, UTF, admin cancel, and auto-cancel are full refunds.
- Stop passing the provider fee into the customer refund math and remove the gateway-fee netting from refund execution, recovery, and webhook close-out; execute the stored `cancellation_refund_amount` as-is.
- Refund provider credentials resolve from the order's `restaurant_id`, including the recovery cron.
- Remove the "plus payment gateway charges" copy from the customer tracker; the preview and post-cancel display show the stored amounts.

**Acceptance**
- Stage 0 online: refund = the full captured amount.
- Stage 1 online: refund = paid − fee (default 40% of food ex-GST); no gateway deduction.
- Owner reject, UTF, dashboard/admin cancel, and auto-cancel: refund = full captured residual.
- The preview, stored refund, and provider refund agree to the paise.
- A refund for an A order uses A's credentials and never touches B's order.

### 08 — Auto-cancel: 5-minute bell, full refund

**Blocked by:** 04, 07

**Work**
- Replace `auto_reject_expired_orders()`:
  - unaccepted `confirmed` orders where `now() > COALESCE(paid_at, created_at) + interval '30 seconds' + interval '5 minutes'`;
  - `cancelled_by = 'auto'`, stage 0, `cancellation_refund_amount = total_amount` for paid online; `payment_status = 'requires_refund'`; COD → `failed`, no refund;
  - abandoned unpaid `created` online orders keep the cleanup, fixed at 5 minutes and tenant-scoped;
  - stale unassigned `preparing`/`ready` keep the prep-deadline rule but become **full refund, no fee** (owner-caused).
- Retire `auto_reject_minutes` as a runtime input (fixed 5 minutes in v1); leave the column for a future setting. Delete the 10-minute floor and the fee subtraction.
- Reuse the existing 30-second `pg_cron` job. Keep the late-capture revive path.
- Update the migration-order/search-path tests for the new function body.

**Acceptance**
- An unaccepted confirmed order auto-cancels at release + 5 minutes with a full refund.
- An accepted or rejected order never auto-cancels via the bell path.
- A stale unassigned accepted order auto-cancels with a full refund and no fee.
- COD auto-cancel creates no refund.
- The owner no longer configures the auto-reject window at runtime.
- The cron remains the 30-second job; unit/integration tests match the new SQL.

### 09 — A-vs-B isolation and money regression suite

**Blocked by:** 01–08

**Work**
- Integration tests (throwaway Supabase): two tenants, identical phone/menu names; order at A is invisible at B for track, owner list, admin transitions, refund execution, recovery, and payment/webhook verification.
- Money tests: stage 0, stage 1, owner reject, UTF, dashboard/admin cancel, auto-cancel, COD; assert no gateway deduction in any customer-visible amount and that the preview equals the applied amount.
- Idempotency tests: same key at A and B creates independent orders; replay stays within one tenant.
- Static gate: add the S1 order tables and the tenant-aware RPC; allowlist remaining order-surface debt by phase. A regression guard prevents reintroducing a post-Accept raw cancel.
- No test uses a live deployment.

**Acceptance**
- The A-vs-B suite passes with B's data present, not an empty database.
- The money matrix is complete and preview = stored = provider refund.
- `npm run verify:static` passes with the S1 order surfaces enabled.
- The post-Accept raw-cancel regression guard fails if the transition is reintroduced.

### 10 — Verification and handoff

**Blocked by:** 01–09

**Work**
- `npm run lint`, `npm run typecheck`, touched Vitest files, `npm run build`, `npm run verify:static`, `npm run db:types`; `npm run test:db` for the DB suite.
- Run the scripted demo in §6 against localhost + throwaway Supabase + Razorpay test keys.
- Record the demo transcript and the gate output in the slice issue; update `spec-v2.md` if a decision changed.

**Acceptance**
- All gates green; no skipped money tests.
- The demo is reproducible from a clean throwaway database.
- Ticket 03's approval was recorded before implementation.

## 6. Demo scenarios (acceptance script)

1. **Isolation.** Create A and B with distinct menus. Order the same item name at both with the same phone. Assert two `orders` rows, two `customers` rows, and that each track page shows only its own order.
2. **Release window.** Pay an online order at A. Accept at +10 s → refused. Wait past +30 s → accept succeeds. Accept after +5 min → refused.
3. **Bell + auto-cancel, with B payment.** Pay an online order at B; the payment verifies and captures under B's keys. Do nothing. At +5 min 30 s the order is `cancelled`, `cancelled_by = 'auto'`, and the refund equals the full captured amount (no fee, no gateway deduction).
4. **Stage 0 cancel.** Pay at A, cancel before Accept (at +10 s, or at +2 min while the bell is ringing). Refund = the full paid amount; no fee; no gateway deduction.
5. **Stage 1 cancel.** Accept at A, then cancel before any rider is assigned. The preview shows the fee; refund = paid − 40% of food ex-GST; no gateway deduction.
6. **Owner reject.** At the bell, reject with a reason. Full refund; no customer fee.
7. **UTF.** Accept, then Unable-to-Fulfil before `ready`. Full refund, audit row, no customer fee.
8. **Dashboard/admin cancel.** Invoke the dashboard cancel action on a `confirmed` order (there is no owner UI for it today; the bell Reject is the S1 UI). Full refund. Post-Accept, the action is refused and UTF is the only owner exit.
9. **COD.** Place COD at A. Cancel before Accept → nothing was collected, no refund row. Cancel after Accept → nothing is collectible in v1; the order closes without chasing the fee.
10. **Cross-tenant id.** Open B's order id under A's slug track route → not found; attempt an owner transition under A → not found.
11. **Transparency.** Before confirming a stage-1 cancel, the screen says "₹X fee will be deducted; ₹Y will be refunded"; after cancellation the order page shows the same X and Y. No gateway-fee line.
12. **Tenant payment proof.** An event signed with A's webhook secret cannot verify B's payment; a checkout on a slug route with no resolvable tenant fails closed.
13. **Idempotency.** Submit the same idempotency key at A and B → one order each; replay within A returns A's order.

## 7. Verification commands

```
npm run lint
npm run typecheck
npx vitest run <touched files>
npm run test:db
npm run build
npm run verify:static
npm run db:types
```

Integration/E2E only against localhost + throwaway Supabase + Razorpay test keys. Never probe a live deployment.

## 8. Risks and open questions

- **Payment/webhook approval (ticket 03).** S1 must change `src/lib/razorpay.ts`, `src/lib/razorpayCredentials.ts`, and `src/app/api/webhook/razorpay/**` for tenant B to take an online payment. Explicit approval is required before that ticket starts; if it is refused, B's online-payment demo is blocked and must not be faked.
- **Webhook tenant discovery before signature verification.** The route must parse a minimal order/payment id to find the tenant, but must not mutate state before verifying the signature with that tenant's secret. Unknown orders fail closed.
- **Customers uniqueness migration.** Replacing the global phone unique with `(restaurant_id, phone)` is safe but schema-changing; backfill only when the tenant is unambiguous.
- **Idempotency uniqueness migration.** Replacing the global unique key with a tenant composite is schema-changing; existing data cannot contain duplicates by definition.
- **Delivery-fee slabs stay deployment-global.** Totals are not fully tenant-configurable until ADR-0005 work; document the limitation, do not expand S1 silently.
- **Accept vs auto-cancel race.** Accept, reject, and auto-cancel all target `confirmed`; keep conditional updates so one wins.
- **Abandoned unpaid timeout.** The current 30-minute default is replaced by the fixed 5-minute policy; the late-capture revive path limits the damage. This is a deliberate behaviour change.
- **Static-gate debt.** Enabling order tables will flag owner/rider/settlement/admin surfaces; ticket 09 converts the S1 surfaces and allowlists the rest by phase. Do not enable the gate in ticket 01.
- **GST on the cancellation fee.** Vendor-neutral v1 decision: one GST-inclusive amount shown to the customer, no split (ADR-0012). Revisit with a CA post-MVP.
- **Auth touch — resolved for S1.** Owner actions assert the session tenant against the path tenant at the action boundary. No edits to `src/lib/auth.ts` or `src/app/actions/authActions.ts`. If the boundary check proves impossible, stop and ask.
- **`quota-no-gate` test.** S1 does not change billing, so this test stays green until S5.

## 9. Approval-required surfaces touched

- `src/lib/razorpay.ts`, `src/lib/razorpayCredentials.ts`, `src/app/api/webhook/razorpay/**`, and potentially `src/app/actions/paymentSettingsActions.ts` — **ticket 03 touches these**. Explicit approval must be recorded before ticket 03 starts.
- `src/lib/auth.ts`, `src/app/actions/authActions.ts`, `src/lib/jwtSecrets.ts`, `src/proxy.ts` tenant/auth logic — **not touched in S1**; the tenant assertion lives at the action boundary. Stop and ask if that fails.
- No destructive migration. New columns and unique-index replacements only; no drops. `auto_reject_minutes` stays.
- No file deletion or moves.
