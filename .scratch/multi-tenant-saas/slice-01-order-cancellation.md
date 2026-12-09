# Slice 01 — Order path + cancellation before rider

**Date:** 2026-12-09  
**Status:** Draft — awaiting go-ahead. No code started.  
**Parent:** `spec-v2.md` §3 S1. Replaces the P2 entry in `spec.md` §9 for this scope; the tenancy architecture in `spec.md` §A–§E still applies.  
**Decisions:** ADR-0002 (cancellation stages/fees), ADR-0003 (settlement), ADR-0004 (owner bell / Unable-to-Fulfil), ADR-0008 (onboarding — not built here), ADR-0010 (billing — not built here).  
**Upstream sync:** `docs/upstream-sync.md` Wave 1 (committed in `f3df7c3`) ports `orders.paid_at`, the release window, and gateway attribution from `source/main`. Tickets 03 and 06 consume those ports instead of rebuilding them.

## 1. Goal

Prove the order graph is tenant-correct and the cancellation money rules are right **before** riders, unreachable, batching, billing, or onboarding exist.

Demo at the end of the slice:

1. Tenant A and tenant B each have a menu, settings, and a customer order.
2. An order placed at `/<slug-a>` carries only A's `restaurant_id`, items, settings, tax, and totals. B sees nothing.
3. A paid online order is releasable at `paid_at + 30 s`, rings the owner bell, and is auto-cancelled with a **full refund** if not accepted within 5 minutes.
4. A customer cancel inside 30 s (stage 0) and after the window (stage 1) produces the documented refund; the customer bears the gateway fee in both.
5. Owner reject, owner Unable-to-Fulfil, and admin cancel produce a **full refund** with no customer fee.
6. Every refund is executed against the order tenant's Razorpay credentials.

Definition of done: the A-vs-B scenarios below pass on localhost + throwaway Supabase + Razorpay test keys, and the gate commands in §7 are green.

## 2. In scope

- M4: `restaurant_id` on the order graph; `tenantDb` handles order tables and the order RPC.
- Tenant-scoped storefront checkout and order read path.
- Order lifecycle `created → confirmed → preparing → ready` plus `cancelled`.
- Owner bell: 30-second release, 5-minute accept/reject window.
- Customer cancel stages 0 and 1 only.
- Owner reject at the bell, owner Unable-to-Fulfil after Accept, admin cancel.
- Auto-cancel of stale unaccepted orders (full refund).
- Cancellation policy setting (flat or percentage, default 40%).
- Refund attribution: customer-caused vs owner/admin/auto-caused.
- A-vs-B isolation tests for orders, cancels, refunds.

## 3. Out of scope

- Riders, rider memberships, offers, dispatch, pickup code, delivery, stage 2/3 settlement, returns (S2).
- Customer-unreachable, COD prepaid-only flag, COD runtime rules beyond creating COD orders (S3).
- Accounts/auth minting, self-serve signup, `provision_tenant` (S4). S1 uses the existing owner session and the path tenant; it does not redesign auth.
- Plans, usage caps, grace/lock, renewal UI (S5). S1 must not turn billing on.
- Batching (S2 rules; the columns stay untouched).
- Petpooja, POS callbacks.
- RLS/NOT NULL lockdown, static-gate expansion R4–R10, branding/PWA, E2E suite (S6).
- Cancellation-fee GST treatment — flagged open in §8.

## 4. Current code facts this slice must respect

| Area | Fact | Consequence |
|---|---|---|
| `orders.restaurant_id` | Exists, **nullable** (`20260930000000_orders_restaurant_id.sql`). | S1 writes it on every path and treats null as a bug; NOT NULL is S6. |
| `order_items`, `payments`, `customers` | No `restaurant_id`. | Add in M4; scope reads/writes by parent order. |
| `tenantDb` | Union is catalog/settings only; `TENANT_RPCS` empty. | S1 adds order tables + `create_order_with_items`; every order query must go through it or an RPC. |
| Order RPC | `create_order_with_items(p_order jsonb, p_items jsonb)` stamps `restaurant_id` from the payload. | Caller must set it from `x-go4bite-tenant`; add/verify a server-side rejection when it is missing or mismatched. |
| Stage resolver | `resolveCancelStage` anchors only on `created_at`; `out_for_delivery → 3`. | S1 adds the release anchor (`paid_at` online, `created_at` COD). |
| Cancellation fee | `restaurant_settings_v2.cancellation_fee` is a single flat number; env default **0**. | S1 adds type + value; code default becomes percentage 40. |
| Refund math | `resolveStageRefundAmountPaise` deducts `payment.fee` **only at stage 3**. | S1 deducts it for every **customer-caused** cancel, and never for owner/admin/auto. |
| Owner accept | `ownerActions.acceptOrder` allows any `confirmed` order and reads `restaurant_settings` id=1. | Must gate on release window and read the tenant's settings. |
| Owner cancel | `VALID_ORDER_TRANSITIONS` allows `cancelled` from `preparing`, `ready`, `out_for_delivery`. | S1 removes the post-Accept raw cancel; post-Accept exit is UTF only. |
| Auto-reject | Function uses `created_at + GREATEST(10, auto_reject_minutes)` (default 30), and at stage 1 subtracts the fee. | S1 replaces with `release anchor + 30 s + 5 min`, full refund, fixed 5 minutes. |
| Refund execution | `refundExecution` / `refundRecovery` / webhook handlers select `cancellation_refund_amount` but not `cancelled_by`. | Pass `cancelled_by` so the gateway deduction is attributed correctly. |
| Credentials | `restaurant_payment_settings` is tenant-keyed; `resolveRazorpayCredentials(tenantId)` exists. | Refunds and captures must pass the order's tenant, never the deployment env fallback. |

## 5. Tickets

Each ticket is one tracker file when the slice starts: `.scratch/multi-tenant-saas/issues/NN-<slug>.md`. Status values: `todo`, `doing`, `blocked`, `review`, `done`.

### 01 — M4 order-graph tenancy

**Status:** todo · **Blocked by:** none

**Work**
- Migration (restaurant-neutral): add `restaurant_id uuid REFERENCES restaurants(id)` and an index to `order_items`, `payments`, `customers`; add `orders.paid_at timestamptz`; add `restaurant_settings_v2.cancellation_fee_type text` with a `flat|percentage` check and default `percentage`.
- Backfill `order_items.restaurant_id` / `payments.restaurant_id` from the parent order; `customers.restaurant_id` from the only restaurant when unambiguous. No tenant-specific values.
- Add `orders`, `order_items`, `payments`, `customers` to `TenantTable`/`TENANT_TABLES`; add `create_order_with_items` to `TENANT_RPCS`.
- Regenerate `src/types/database.types.ts`.

**Acceptance**
- `tenantDb(tenantA).select('orders')` returns only A rows; insert/update refusals behave like the catalog tables.
- A mismatch between `p_order->>'restaurant_id'` and the tenant argument is rejected server-side.
- `npm run db:types` diff is limited to the new columns/tables.

### 02 — Tenant-scoped checkout

**Status:** todo · **Blocked by:** 01

**Work**
- `orderActions` quote/create resolve the tenant from the proxy header and pass it to item lookup, settings, tax, delivery fee, and `create_order_with_items`.
- Customer identity stays per tenant: `customers` rows are `(restaurant_id, phone)`; an existing phone at another tenant is a different row.
- Idempotency key remains per tenant.
- COD orders are created as `confirmed`; online orders as `created` until capture, then `confirmed` with `paid_at = capture time`.
- Order read/track path is tenant-scoped; an order id from tenant B is "not found" under tenant A.

**Acceptance**
- Same phone orders at A and B → two orders, two customers rows, no cross-read.
- Forging a body/query `restaurant_id` or `slug` does not change the tenant.
- A catalog item from B cannot be ordered at A (rejected, not priced).

### 03 — Owner bell and Accept gate

**Status:** todo · **Blocked by:** 01, 02

**Work**
- `ownerActions.acceptOrder`: reject before `release_anchor + 30 s`; read `restaurant_settings_v2` for the order tenant; keep the existing distance/prep-deadline behavior.
- Bell list (`getConfirmedOrders`) excludes orders inside the release window and orders already cancelled.
- Accept transitions `confirmed → preparing` with `accepted_at`; concurrent accept is a no-op ("state changed").
- Reject at the bell: `confirmed → cancelled`, `cancelled_by = 'owner'`, full refund, `cancel_reason` required (short reason list).

**Acceptance**
- Accept inside 30 s is refused with a clear message; the same click after the window succeeds.
- Reject at the bell refunds the full captured amount (online) and leaves COD with nothing to refund.
- No owner action can cancel a `preparing`/`ready` order except UTF (ticket 05).

### 04 — Cancellation policy setting

**Status:** todo · **Blocked by:** 01

**Work**
- Replace `loadCancellationFee` with `loadCancellationPolicy(restaurantId): { type: 'flat' | 'percentage'; value: number }`; fail-open to `{ percentage, 40 }`.
- Settings form: type selector + value; percentage hint "of food subtotal excluding GST", max 100; flat value max is clamped by the order total.
- `computeCancellationRefund` accepts the policy:
  - percentage: `fee = clamp(subtotal_after_discount × value / 100, 0, subtotal_after_discount)`;
  - flat: `fee = clamp(value, 0, total)`;
  - stage 0 always `fee = 0`.
- Store the applied fee on the order (`cancellation_fee_amount`) for audit and owner overview.
- Customer cancel preview and the actual cancel call use the same function.

**Acceptance**
- Default policy on a fresh tenant is 40% of food ex-GST.
- Percentage 100 is capped at the food subtotal, never the delivery fee or total.
- Flat and percentage both render the same number in preview and in the stored refund.

### 05 — Post-accept exits: Unable-to-Fulfil

**Status:** todo · **Blocked by:** 03

**Work**
- Add `ownerUnableToFulfil(orderId, reason)` for `preparing`/`ready` orders with no rider.
- Writes `cancelled_by = 'owner'`, `cancel_reason = 'unable_to_fulfil: …'`, plus audit fields (`utf_at`, `utf_by`, `utf_reason`); full refund; owner bears gateway.
- UI: a secondary, confirm-twice action with a reason; never a one-tap cancel.
- Owner platform-admin force-cancel stays out of S1.

**Acceptance**
- UTF before Accept is refused (use Reject); UTF after `ready` (no rider) succeeds.
- UTF produces a full refund and an audit row.
- The generic admin transition map no longer offers `cancelled` from `preparing`/`ready`/`out_for_delivery`.

### 06 — Cancellation math and gateway attribution

**Status:** todo · **Blocked by:** 01, 04

**Work**
- Add `releaseAnchorAt` to `resolveCancelStage`: online → `paid_at`, COD → `created_at`; never a client timestamp.
- Stage 0 = within 30 s of the anchor; stage 1 = after, no rider. Stages 2/3 remain dormant in S1 (no rider path) but the resolver stays.
- Refund execution: carry `cancelledBy` from the order into `resolveStageRefundAmountPaise`; deduct `payment.fee` when `cancelledBy === 'customer'`, at every stage; never deduct for `owner`, `admin`, `auto`.
- `refundExecution`, `refundRecovery`, and the Razorpay webhook handlers select and pass `cancelled_by`.
- Refund provider credentials resolve from the order's `restaurant_id`, including the recovery cron.

**Acceptance**
- Stage 0 online: refund = total − gateway fee; stage 1: refund = total − fee − gateway fee.
- Owner/admin/auto: refund = full captured residual; gateway stays with the owner.
- A refund for an A order never uses B's keys and never touches B's order.
- The stored `cancellation_refund_amount` plus the gateway deduction reconcile to the provider refund exactly (paise).

### 07 — Auto-cancel: 5-minute bell, full refund

**Status:** todo · **Blocked by:** 03, 06

**Work**
- Replace `auto_reject_expired_orders()`:
  - unaccepted `confirmed` orders where `now() > COALESCE(paid_at, created_at) + interval '30 seconds' + interval '5 minutes'`;
  - `cancelled_by = 'auto'`, stage 0, `cancellation_refund_amount = total_amount` for paid online; `payment_status = 'requires_refund'`; COD → `failed`, no refund;
  - abandoned unpaid `created` online orders keep the existing 5-minute cleanup;
  - stale unassigned `preparing`/`ready` keep the existing prep-deadline rule but also become **full refund, stage 0, no fee**.
- Retire `auto_reject_minutes` as a runtime input (fixed 5 minutes in v1); leave the column for a future setting. Delete the 10-minute floor and the fee subtraction.
- Update the migration-order/search-path tests for the new function body.

**Acceptance**
- An accepted order never auto-cancels.
- A rejected order never auto-cancels.
- Auto-cancel refunds the full amount and the owner bears the gateway fee.
- The cron runs from `pg_cron` every 30 s; the unit/integration tests match the new SQL.

### 08 — A-vs-B isolation tests

**Status:** todo · **Blocked by:** 01–07

**Work**
- Integration tests (throwaway Supabase): two tenants, identical phone/menu names; order at A is invisible at B for track, owner list, admin transitions, refund execution, and the recovery cron.
- Money tests: stage 0/1 with gateway fee; owner reject; UTF; admin cancel; auto-cancel; COD cancel.
- Static gate: any new order query outside `tenantDb`/RPC is a failure.
- Regression guard: the removed post-Accept owner cancel cannot be reintroduced by the generic transition map.

**Acceptance**
- The A-vs-B suite passes with B's data present (not an empty database).
- `npm run verify:static` passes with order tables added to the gate.
- No test uses a live deployment.

### 09 — Verification and handoff

**Status:** todo · **Blocked by:** 01–08

**Work**
- `npm run lint`, `npm run typecheck`, touched Vitest files, `npm run build`, `npm run verify:static`, `npm run db:types`.
- Run the scripted demo in §6 against localhost + throwaway Supabase + Razorpay test keys.
- Record the demo transcript and the gate output in the slice issue; update `spec-v2.md` if a decision changed.

**Acceptance**
- All gates green; no skipped money tests.
- The demo is reproducible from a clean throwaway database.

## 6. Demo scenarios (acceptance script)

1. **Isolation.** Create A and B with distinct menus. Order the same item name at both with the same phone. Assert two `orders` rows, two `customers` rows, and that each track page shows only its own order.
2. **Release window.** Pay an online order at A. Accept at +10 s → refused. Wait past +30 s → accept succeeds.
3. **Bell + auto-cancel.** Pay an online order at B, do nothing. At +5 min 30 s the order is `cancelled`, `cancelled_by = 'auto'`, and the refund equals the full captured amount (no fee, no gateway deduction from the customer).
4. **Stage 0 cancel.** Pay at A, cancel at +10 s. Refund = total − gateway fee; no cancellation fee; rider not involved.
5. **Stage 1 cancel.** Pay at A, wait past 30 s, cancel before Accept. Refund = total − 40% of food ex-GST − gateway fee.
6. **Owner reject.** At the bell, reject with a reason. Full refund; no customer fee.
7. **UTF.** Accept, then Unable-to-Fulfil before `ready`. Full refund, audit row, no customer fee.
8. **Admin cancel.** Use the owner dashboard cancel path on a `confirmed` order. Full refund, not a customer fee.
9. **COD.** Place COD at A, cancel at stage 1. No gateway fee, nothing collected, order closes with no refund row.
10. **Cross-tenant id.** Open B's order id under A's track route → not found; attempt owner transition under A → not found.

## 7. Verification commands

```
npm run lint
npm run typecheck
npx vitest run <touched files>
npm run build
npm run verify:static
npm run db:types
```

Integration/E2E only against localhost + throwaway Supabase + Razorpay test keys. Never probe a live deployment.

## 8. Risks and open questions

- **Auth touch (approval-required).** S1 does not redesign auth, but owner actions must assert the session's tenant against the path tenant. If that requires editing `src/lib/auth.ts` or `src/app/actions/authActions.ts`, get explicit approval first. Workaround for the slice: assert at the action boundary using the existing session helper without changing the auth module.
- **GST on the cancellation fee.** The fee is computed on food ex-GST, but whether the retained fee carries GST is an accounting question. Decide before ticket 04 closes; the code keeps the fee as a single rupee number either way.
- **Online capture timing.** `paid_at` must be set by the server on capture/webhook, never by the client. If the webhook is delayed, the release anchor is the capture time, not the order creation time — verify the webhook writes it.
- **Auto-cancel vs owner bell race.** Accept and auto-cancel both target `confirmed`; both must be conditional updates so one wins. Test the race.
- **Legacy orders.** Fresh fork means no data migration. If any throwaway DB has null `restaurant_id` orders, they are test data; do not build a legacy path for them.
- **`quota-no-gate` test.** S1 does not change billing, so this test stays green until S5.

## 9. Approval-required surfaces touched

- `src/lib/auth.ts`, `src/app/actions/authActions.ts`, `src/lib/jwtSecrets.ts`, `src/proxy.ts` tenant/auth logic — only if the session-tenant assertion needs it.
- `src/lib/razorpay.ts`, `src/lib/razorpayCredentials.ts`, `src/app/api/webhook/razorpay/**`, `src/app/actions/paymentSettingsActions.ts` — only if refund attribution needs a credential-resolution change.
- No destructive migration. New columns only; no drops. `auto_reject_minutes` stays.
- No file deletion or moves.
