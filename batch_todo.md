# Bug Register — Untested Paths (Phase 2)

Method: human walkthrough of every actor path (customer, owner, rider, platform), then adversarial verification of the paths where failure costs **money**, **trust**, or **breaks/breaches the system**. Findings only — no fixes applied.

> **Verification contract (goal session).** A VC is a business-outcome check, not a lint/file-content check. It must be **RED on today's code** and **GREEN after the fix**; a VC that cannot fail today is not proof. Drive the real path: the shipped anon key, a customer with/without a session, a replayed admin cookie, a signed webhook, a provider mock only at the network edge. Fixtures use `ZZ-…` TAG rows and are swept. Build/lint are gates, not evidence.

**Goal objective (copy/paste):** Close every open finding in this file — P1–P12, P14, P15, P18, P20. A fix is done only when its `VC-Pn` is demonstrated failing on the pre-fix tree and passing after the fix, with the listed regression gates green. P21 is explicitly deferred (not a blocker).

**Preflight (before starting the goal):** run the red check for each VC. If any VC is already green today, reclassify it as a regression guard (or drop it) — do not carry a non-failing check into the goal as if it were proof.

**Severity legend**

| Level | Meaning |
|---|---|
| HIGH | Live risk of money loss, PII/breach, or mass order failure |
| MED | Conditional money loss, authorization gap, or degraded trust |
| LOW / OPS | Hardening, edge-case reporting, deployment gaps |

**Status key:** `CONFIRMED` = reproduced by reading the exact code path; `CONDITIONAL` = requires a specific operational condition; `KNOWN` = documented/accepted behavior.

---

## HIGH

### P1 — Anonymous users can read every rider's GPS history and live stream
- **Area:** Privacy / breach
- **Evidence:** `supabase/migrations/20261015120000_tracking_pipeline.sql:54-63` re-grants `SELECT ON rider_locations TO anon`, policy `FOR SELECT TO anon USING (true)`, and lines 65-78 add the table to the realtime publication. Anon key ships to the browser (`src/lib/supabase.ts:14-31`); live subscription in `src/components/OrderTracker.tsx:208-229`; anon client also in `src/hooks/useMenu.ts:30,92`.
- **Path:** Anyone with the public anon key calls `GET /rest/v1/rider_locations?select=*` (48h of history) or subscribes to `postgres_changes` and watches all riders move. Rider UUIDs are exposed, enabling correlation with other tables.
- **Impact:** Trust + breach. Continuous location surveillance of delivery staff; no authentication at all.
- **Fix:** Revoke the anon grant and policy, remove from publication. The customer tracker already polls `getOrderTrackingData` every 10s as a backstop.
- **Confidence:** CONFIRMED.
- **VC-P1 — the anon key cannot read or subscribe to rider locations.**
  - **Drive:** seed a rider + `rider_locations` rows; from an anon client using the shipped publishable key call `.from('rider_locations').select('*')` and subscribe to `postgres_changes` for 5s. Then load a customer tracking page for an assigned order.
  - **PASS:** anon REST returns `42501` or zero rows; the realtime channel delivers no location event; the customer tracker still shows the rider dot (via the server action/poll).
  - **FAIL (today):** anon REST returns rows and the channel receives live location updates.
  - **Harness:** live `src/tests/integration/rls/anon.test.ts` (TAG seed; flip the current "Layer 4" assertion to denial) + invert `src/tests/unit/migrations/trackingPipeline.test.ts`, which currently asserts the vulnerable grant/policy.

### P2 — Unauthenticated order lookup returns full customer PII
- **Area:** Privacy / breach
- **Evidence:** `src/app/actions/trackActions.ts:116-131` `getOrderById(id)` treats the UUID as a bearer credential, selects `customer_name`, `customer_phone`, `delivery_address`, `items`, `rider_phone`, `route_polyline`, with **no session check and no rate limit**. Public page `src/app/track/order/[id]/page.tsx:38,92` renders it (via `getOrderTrackingData`, which is rate-limited 40/min per client+order at `trackActions.ts:209-228` but still unauthenticated).
- **Path:** Any leaked/shared/screenshotted order URL (WhatsApp support, browser history, referrer) exposes name, phone, address and basket. `getOrderById` itself has no read cap, so UUIDs can be probed/retried without limit.
- **Impact:** Trust + breach. Home address + phone + order contents.
- **Fix:** Require the customer session (orderIds contains id) or an HMAC-signed tracking token; rate-limit both reads; return only fields the tracking UI needs.
- **Confidence:** CONFIRMED.
- **VC-P2 — an order URL is not a bearer credential.**
  - **Drive:** place an order in browser A; copy `/track/order/<id>` and open it in a fresh incognito context B (no cookies). Separately call `getOrderById(<id>)` with no session and no token.
  - **PASS:** B shows no customer name/phone/address/items (the page gates, requires OTP, or refuses); A still tracks normally; the raw call returns not-found/unauthorized with **zero PII**.
  - **FAIL (today):** B renders the full order and the raw call returns customer PII.
  - **Harness:** Playwright two-context test + unit test on `trackActions` with no session cookie.

### P3 — Every confirmed order auto-cancels after 5 minutes
- **Area:** Money / trust / core lifecycle
- **Evidence:** `supabase/migrations/20260919000005_auto_cancel_stale_orders.sql:21-30` cancels `confirmed` orders older than `auto_reject_minutes` (paid → `requires_refund`, else `failed`). Scheduled every 30s in `supabase/migrations/20260519100000_phase5_owner_dashboard.sql:75-79`. COD orders are inserted directly as `confirmed` (`src/app/actions/orderActions.ts:448`). Default is 5 minutes (`20260519100000:16`, `onboardingActions.ts:71`) and there is **no admin UI or action to change it** (only types/tests reference the column).
- **Path:** Rush hour → owner does not tap Accept within 5 minutes → order auto-cancelled. COD becomes `failed`; online-paid goes to `requires_refund` and is auto-refunded 30 min later (P4). The kitchen may already be preparing.
- **Impact:** Lost sales, refunded food, angry customers, owner distrust of the platform. This is the highest-frequency real-world money leak.
- **Fix:** Make the window owner-configurable (settings), raise the default, and/or exclude COD + only auto-cancel after an owner notification/ack window.
- **Confidence:** CONFIRMED.
- **VC-P3 — the acceptance window is operator-controlled and does not eat live orders.**
  - **Drive:** set `auto_reject_minutes = 20` through the owner settings action/UI; seed a `confirmed` online-paid order aged 6m, a `confirmed` online-paid order aged 21m, and a COD `confirmed` order aged 6m; invoke `auto_reject_expired_orders()` (as pg_cron does).
  - **PASS:** both 6m orders remain `confirmed`; the 21m order becomes `cancelled/cancelled_by='auto'` with `requires_refund`; the owner can change the value from the dashboard with no deploy and the new value survives reload.
  - **FAIL (today):** the 6m orders are cancelled under the fixed 5-minute default, or no UI/action can change the value.
  - **Harness:** live integration with `supabaseAdmin.rpc('auto_reject_expired_orders')` after seeding `created_at`; unit for the settings action.

### P4 — Review-flagged orders are auto-refunded in full after 30 minutes
- **Area:** Money
- **Evidence:** `src/app/actions/ownerActions.ts:1395-1553` `runRefundRecovery` selects `payment_status = requires_refund` with `updated_at < now - 30min`, atomically claims to `refund_processing`, then refunds the entire remaining captured amount automatically. `recoverStuckRefunds()` at `:1398` uses the same core.
- **Path:** Any order flagged for review (amount mismatch, refused revive, owner cancel) becomes a full refund 30 min later with no human in the loop — even if the customer already received the food.
- **Impact:** Direct money loss + policy violation (partial-refund policy bypassed).
- **Fix:** Require human confirmation above a threshold, or restrict auto-refund to cancelled + undelivered orders.
- **Confidence:** CONFIRMED.
- **VC-P4 — review-flagged money is not auto-refunded without a human.**
  - **Drive:** seed a **delivered** order with a captured payment, `payment_status='requires_refund'`, and `updated_at` 31 minutes ago; call `runRefundRecovery()`.
  - **PASS:** zero `razorpay.payments.refund` calls; the order stays `requires_refund` (or a review state) and is visible in the owner UI; an owner-initiated refund still refunds exactly once.
  - **FAIL (today):** recovery calls `payments.refund` and flips the order to `refunded`.
  - **Harness:** `ownerActions` unit with mocked Razorpay asserting call count `0`; reuse `money-failure-repros.test.ts` concurrency pattern for exactly-once.

### P5 — Partial provider-side refunds can escalate into a full auto-refund
- **Area:** Money (conditional)
- **Evidence:** `src/lib/paymentVerify.ts:44,81-82` computes `capturedPaise = amount - amount_refunded`. `src/app/api/cron/reconcile-payments/route.ts:90-123` flags `amount-mismatch` / `paid-but-not-captured` as `requires_refund` for statuses `(pending, failed, paid)` — including `paid`. P4 then refunds the remainder.
- **Path:** Owner issues a partial goodwill refund in the Razorpay dashboard; the webhook is missed or misconfigured (exactly when reconcile matters); order stays `paid`; cron sees a divergent amount, flags it, and the sweep refunds the rest.
- **Impact:** Over-refund of the remaining balance; money loss. Conditional on dashboard-side partial refunds.
- **Fix:** Treat `amount_refunded > 0` as a legitimate partial-refund state; never auto-full-refund a paid order that already has a refund.
- **Confidence:** CONDITIONAL (code path confirmed; needs a dashboard partial refund + missed webhook).
- **VC-P5 — a legitimate partial refund never escalates to a second refund.**
  - **Drive:** order total ₹240, `payment_status='paid'`; provider payment is `{status:'captured', amount:24000, amount_refunded:5000}`; run `classifyPaymentDivergence`, then the reconcile cron, then `runRefundRecovery()`.
  - **PASS:** classified as partial/consistent (not `amount-mismatch`); the order is not queued for a full auto-refund; zero new `payments.refund` calls; the ₹190 residual is not refunded.
  - **FAIL (today):** classified `amount-mismatch` → `requires_refund` → P4 refunds ₹190.
  - **Harness:** `src/tests/unit/lib/paymentVerify.test.ts` + `reconcile-payments` route unit + `ownerActions` unit; assert provider call count.

### P6 — Unauthenticated Google Maps cost amplifier
- **Area:** Direct cash loss / abuse
- **Evidence:** `src/app/actions/orderActions.ts:300-324` `quoteOrder` explicitly has **no rate limit, no license gate, no idempotency**; it calls `computeOrderPricing` → `getGoogleMapsRouteData` (`src/app/actions/distanceActions.ts:80`, only an IP 60/min and global `gmaps_route_global` 240/min inside). The leg cache is keyed by 4dp coordinates.
- **Path:** Script varies lat/lng per request → unique cache keys → ~240 billed Compute Routes calls/min (≈345k/day) across whichever instances the global limiter allows. Works even while the restaurant license is locked.
- **Impact:** Google Maps bill blowout; potential API quota exhaustion for real customers.
- **Fix:** Per-IP limit + cart/session token on `quoteOrder`, coarse-grid caching, license gate, and consider moving the global budget to a shared store (P21).
- **Confidence:** CONFIRMED.
- **VC-P6 — quote spam cannot burn the Google budget.**
  - **Drive:** mock the Compute Routes call; from one unauthenticated client issue 100 `quoteOrder` requests within a minute with 100 distinct coordinate pairs; repeat with the restaurant license locked.
  - **PASS:** provider calls stay inside a documented per-client budget (≤10/min for this VC); excess requests are rejected **before** any Google call; a locked license returns denied with 0 provider calls.
  - **FAIL (today):** the requests produce dozens of billed calls (only the internal 60/min IP cap applies), and a locked license still quotes.
  - **Harness:** `orderActions`/`quoteOrder` unit with `getGoogleMapsRouteData` mocked and a call counter; route-level test for the license gate.

---

## MEDIUM

### P7 — Overage billing counts orders that never happened
- **Area:** Billing / trust
- **Evidence:** `src/app/actions/usageActions.ts:50-54` counts **all** orders with `deleted_at IS NULL` since the IST month start — including cancelled, auto-cancelled, failed-payment, refunded and unpaid orders. Overage is ₹2.50/order (`src/lib/plans.ts`).
- **Path:** A restaurant with many cancellations/failed online payments is billed for them.
- **Impact:** Overcharge and invoice disputes.
- **Fix:** Define billable = delivered (and/or paid non-cancelled) and count only that.
- **Confidence:** CONFIRMED.
- **VC-P7 — invoices count only money-bearing orders.**
  - **Drive:** in one IST billing month seed 2 `delivered/paid`, 1 `delivered/COD`, 3 `cancelled`/`failed`/`refunded`, and 1 `pending`; call `getMonthlyUsage()`.
  - **PASS:** `ordersUsed === 3` (delivered); cancelled/failed/refunded/pending are excluded and the overage is computed from 3.
  - **FAIL (today):** `ordersUsed === 7`.
  - **Harness:** extend `src/tests/unit/actions/usageActions.test.ts` (mock chain asserts the status filter) + live `src/tests/integration/license/usage-credit.live.test.ts`.

### P8 — Push subscriptions are not scoped to the authenticated rider
- **Area:** Authorization
- **Evidence:** `src/app/actions/pushSubscriptionActions.ts:28-39` upserts on conflict `token` and sets `rider_id` to the caller; `:51-71` deletes `.eq('token', token)` with **no rider_id filter**.
- **Path:** If a device token leaks, another authenticated rider can delete or hijack the row → target rider stops receiving offers/delivery pushes.
- **Impact:** Cross-rider DoS; low likelihood, real authz gap.
- **Fix:** Scope the delete by session rider; verify ownership before upsert.
- **Confidence:** CONFIRMED.
- **VC-P8 — rider B cannot reassign or delete rider A's push token.**
  - **Drive:** rider A saves token `T`; rider B (authenticated) calls `savePushSubscription` with token `T` and then `deletePushSubscription(T)`; send an offer push to A.
  - **PASS:** A's row still has `rider_id=A`; B's upsert is rejected or stored separately; B's delete removes 0 rows; A receives the push.
  - **FAIL (today):** A's row is reassigned to B or deleted.
  - **Harness:** unit with two mocked rider sessions + `supabaseAdmin`; optionally the live RLS harness.

### P9 — Idempotency key regenerated on every submit → duplicate orders on retry
- **Area:** Money / trust
- **Evidence:** `src/components/CheckoutForm.tsx:831` (COD) and `:909` (online) call `crypto.randomUUID()` inline. In-flight double-click is guarded by `isSubmittingRef` (`:855-876`, online flow), but an error/timeout/refresh/re-mount produces a new key. Server replay (`orderActions.ts:354-372`) only dedupes when the **same** key is reused.
- **Path:** First request succeeds server-side but the response is lost → user retries → second order created; online path can charge twice.
- **Impact:** Duplicate orders, duplicate charges, support load.
- **Fix:** Persist one key per cart/attempt (sessionStorage keyed by cart hash); rotate only after success/abandon.
- **Confidence:** CONFIRMED.
- **VC-P9 — a lost response + retry produces exactly one order (one charge).**
  - **Drive:** submit checkout; drop the first response after the server commit; click Place Order again (and reload → retry). Query orders by customer.
  - **PASS:** exactly 1 order and 1 idempotency key; the online path creates exactly 1 Razorpay order/payment.
  - **FAIL (today):** 2 orders and, online, 2 charges.
  - **Harness:** Playwright route interception (drop the response) + `checkoutDoubleSubmitGate.test.ts`-style component test asserting the same key is reused across retries.

### P10 — `getAutoCompletedOrders` is unauthenticated and leaks order UUIDs
- **Area:** PII chain
- **Evidence:** `src/app/actions/ownerActions.ts:1040-1056` has **no** `verifyAdminSession`; returns up to 10 order ids + `auto_completed_at` for the last 24h. Only caller is `src/app/admin/layout.tsx:196` (should be admin-gated).
- **Path:** Anonymous caller gets ids of auto-completed (Rapido) orders; chained with P2 → full name/phone/address.
- **Impact:** PII amplification.
- **Fix:** Add `verifyAdminSession`.
- **Confidence:** CONFIRMED.
- **VC-P10 — auto-completed IDs require an admin session.**
  - **Drive:** call `getAutoCompletedOrders()` with no cookie, then with a valid admin cookie.
  - **PASS:** unauthenticated → unauthorized/empty array; admin → up to 10 ids.
  - **FAIL (today):** unauthenticated caller receives order UUIDs.
  - **Harness:** unit with `verifyAdminSession` mocked false/true.

### P11 — Cancelled + paid orders can be stranded with no refund path
- **Area:** Money
- **Evidence:** `src/app/actions/adminActions.ts` cancel path (~180-240) calls `initiateRefund` only for online+paid and returns `{ success: true, warning }` if it fails. `initiateRefund` (`ownerActions.ts:1261-1393`) sets `requires_refund` **only** in the provider-unconfigured branch; on provider fetch failure it returns false and leaves `payment_status = paid`. The recovery sweep reads only `refund_processing` and `requires_refund`, never `cancelled + paid`.
- **Path:** Provider fetch hiccup during a cancel → order cancelled, money captured, no automated refund, no surfaced flag.
- **Impact:** Customer paid for a cancelled order and must chase support.
- **Fix:** Atomically set `requires_refund` on any paid-order cancel **before** attempting the refund; never leave `cancelled + paid`.
- **Confidence:** CONFIRMED.
- **VC-P11 — a paid cancellation can never strand money.**
  - **Drive:** paid order; admin cancels while provider `payments.fetch/refund` throws; inspect the row, then run recovery/retry.
  - **PASS:** row is `cancelled` and `payment_status ∈ {requires_refund, refund_processing}` — never `cancelled + paid`; the next attempt refunds exactly once.
  - **FAIL (today):** row lands `cancelled + paid` with no automated pickup.
  - **Harness:** `adminActions` unit with mocked Razorpay failure + second `initiateRefund` proving exactly-once.

### P12 — Webhook returns 500 forever for terminal states
- **Area:** Availability / payment reliability
- **Evidence:** `src/app/api/webhook/razorpay/route.ts:289-337` `handlePaymentFailed` early-returns 200 only when `paid`; its guarded update covers `(pending, failed)` and not-cancelled, so terminal states (`refunded`, `refund_processing`, `cancelled`) → 0 rows → 500 → Razorpay retries indefinitely. `handlePaymentCaptured` (`:143-287`) acks `paid`/`refund_processing`/`refunded`, but still returns 500 on 0-row flag/update paths (e.g. a captured event on a `requires_refund` order) and for normal updates outside `(pending, failed)`.
- **Path:** Legitimate late/duplicate events loop until Razorpay disables the endpoint, affecting all future payments for the clone.
- **Impact:** Payment notification outage.
- **Fix:** Return 200 (ack + log) for terminal/ignored states.
- **Confidence:** CONFIRMED.
- **VC-P12 — terminal webhook events are acknowledged, not retried forever.**
  - **Drive:** POST signed events: `payment.failed` for orders in `refund_processing`, `refunded`, and `cancelled`; `payment.captured` for an order in `requires_refund`; a duplicate `payment.captured` for a `paid` order.
  - **PASS:** every terminal/duplicate event returns 2xx; refund/paid states do not regress; an invalid signature still returns 400.
  - **FAIL (today):** at least one terminal event returns 500.
  - **Harness:** route-handler unit with a mocked signature + `claimWebhookEvent`; assert status per event and final DB state.

### P14 — Future tables inherit anon SELECT by default
- **Area:** Systemic authorization
- **Evidence:** `supabase/migrations/20260918000002_fix_role_grants.sql:9-10` `ALTER DEFAULT PRIVILEGES ... GRANT SELECT ON TABLES TO anon, authenticated`.
- **Path:** Every table created later gets anon SELECT; today RLS saves it, but one future table created without RLS is instantly world-readable.
- **Impact:** Latent breach.
- **Fix:** Drop the anon/authenticated default privilege; grant per table explicitly.
- **Confidence:** CONFIRMED (no live leak today — see Verified Safe).
- **VC-P14 — new tables are deny-by-default.**
  - **Drive:** replay all migrations on embedded Postgres (`scripts/replay-migrations.js`), then `CREATE TABLE public.vc_canary(...)` with no policies; `SET ROLE anon` and `SELECT`; inspect `pg_default_acl` for `anon`.
  - **PASS:** anon SELECT raises `permission denied` / returns 0 rows; no anon default SELECT on tables or sequences.
  - **FAIL (today):** anon reads the canary table because of the inherited grant.
  - **Harness:** extend `src/tests/unit/migrations/bootstrapReplay.test.ts` (embedded PG) with the canary + ACL assertion; the live `anon.test.ts` pattern can double-check.

---

## LOW / OPS — do NOT discard

These carry a LOW/OPS label but have real money/auth/security consequences.
They are intentionally retained — do not remove them as "low impact."

### P15 — Admin sessions are not revocable on password change/logout
- **Evidence:** `src/app/actions/authActions.ts:107-110` issues a 24h `role=admin` JWT with no `token_version`; `:129-133` logout only deletes the cookie; `:136-181` `changePassword` does not bump a token epoch (unlike riders' `token_version`).
- **Impact:** A stolen admin cookie stays valid up to 24h after rotation. **Fix:** admin `token_version` or shorter TTL.
- **VC-P15 — password change/logout invalidates old admin cookies.**
  - **Drive:** login → save cookie `C`; change password; replay `C` against an admin action; login again → logout → replay `C`.
  - **PASS:** `C` is rejected (`Unauthorized`) after both; a fresh login works.
  - **FAIL (today):** `C` still passes `verifyAdminSession` for up to 24h.
  - **Harness:** unit with real `jose` + mocked `owner_credentials` (mirror `riderTokenEpoch.test.ts`); E2E optional.

### P18 — Rider accept can fall back to a flat ₹41 earning
- **Evidence:** `src/app/actions/riderActions.server.ts:284,446-470` seeds `earning = 41` and keeps `order.rider_earning ?? 41` when the order has no stored route and no coords; with route data it computes `calculateRiderEarning(distanceKm)`.
- **Impact:** Under/overpay versus the actual route. **Fix:** remove the magic fallback or refuse the accept; derive from stored route when possible.
- **VC-P18 — rider pay is derived or refused, never a magic ₹41.**
  - **Drive:** accept one order with `distance_km=5` and one with no distance/route/coords.
  - **PASS:** first earning equals `calculateRiderEarning(5)`; the second is refused with a clear "cannot determine distance" error (or derived from stored data) — `41` appears only if the calculation actually yields it.
  - **FAIL (today):** the no-route order is silently paid ₹41.
  - **Harness:** `riderActions.server` unit with mocked `supabaseAdmin`.

### P20 — No scheduler configured for two money-critical crons
- **Evidence:** `vercel.json` contains only `{ "regions": ["bom1"] }`. pg_cron covers auto-reject (30s), purge (daily) and complete-stuck-orders (2h), but `/api/cron/reconcile-payments` and `/api/cron/recover-refunds` need an external scheduler; `docs/archive/DEPLOY-CHECKLIST.md:38` only sets `CRON_SECRET`.
- **Impact:** Orphan payments/refunds never reconcile if the scheduler was never wired. **Fix:** verify and document the actual scheduler.
- **VC-P20 — no money cron is left unscheduled.**
  - **Drive:** enumerate every `/api/cron/*` route and compare with `vercel.json` crons + pg_cron jobs; on a migrated DB query `cron.job`; check each money cron has a successful run within 2× its interval.
  - **PASS:** `reconcile-payments` and `recover-refunds` have a named scheduler (Vercel cron or documented external) and a last-run record within 2× their interval; the three pg_cron jobs exist.
  - **FAIL (today):** `vercel.json` has zero crons, docs name no scheduler, and there is no proof the two routes ever ran.
  - **Harness:** `scripts/verify-scheduler.mjs` (or a Vitest file) for repo parity + live `cron.job`/last-run check in the deploy checklist.

### P21 — Rate limiter is per-process in-memory
- **Evidence:** `src/lib/rateLimit.ts:1-78` uses a module-level `Map`, with the documented `BUG-003` acceptance of per-instance enforcement.
- **Impact:** Multi-instance serverless weakens login/OTP/order/Google limits; amplifies P6. **Fix (later):** Redis/Upstash shared store.
- **VC-P21 — limits hold across instances (deferred).**
  - **Drive:** boot two server instances (or two route workers); exhaust a login/OTP/quote limit in A; call B with the same key.
  - **PASS:** B also returns 429.
  - **FAIL (today):** B allows the request.
  - **Note:** accepted risk until a shared store exists. If deferred, mark this VC **DELEGATED** (deployment must stay single-instance); it is not a pass.

---

## Verified Safe (do not re-report)

- `owner_credentials`, `restaurant_payment_settings`, `restaurant_profile`, `push_subscriptions`: RLS enabled, no policies → anon gets zero rows (`20261004000000:11`, `20261004010000:14`, `20261004020000:22`, `20261014000000:23`).
- RPC execute revoked from PUBLIC for `join_batch`, `join_batch_held_pair`, `deliver_order`, `increment_rider_settlement`, `create_order_with_items`, `auto_reject_expired_orders`, `purge_old_rider_locations` (`20260913000000`); later RPCs revoke PUBLIC individually (`settle_rider_week` `20260919000009:71`, `record_rider_location` `20261015120000:51`, `force_close_stale_returns` `20261018000200:53`). `db_now` is intentionally anon.
- `create_order_with_items` recomputes the total from DB prices + delivery fee − discount; the client total is ignored (HUNT-004); `payment_status` is server-set to `pending`.
- `orders_tracking` is `security_invoker` with anon revoked; `orders_broadcast` / `riders_tracking` revoked (`20260919000001`, `20260919000004`, `20260926000000`).
- Settlement filters `delivered_at` inside the IST week; bonus math applies +5.5h; `settle_rider_week` uses advisory lock + delta.
- Customer cancel gate only allows stage 0 / unpaid `created`.
- Admin, rider, payout, settlement, report, menu/offer write and rider-management actions all verify sessions.
- Checkout double-click is guarded synchronously; price re-confirm TOCTOU flow exists.
- The Supabase anon key being public is by design — the defect is what anon can read (P1).

---

## Next steps (recommended order)

1. **P1, P2, P10** — stop the data exposure first (one migration + two session checks).
2. **P3, P4, P5, P11** — lifecycle/refund correctness; this is where money is actively lost.
3. **P6, P9** — cost + duplicate-charge protection.
4. **P12, P20** — payment-event reliability.
5. **P7, P8, P14, P15, P18, P21** — billing accuracy, authz hardening, ops.

Each fix should land with a regression test that fails on the current five-minute/auto-refund/anon-read behavior.

---

## Goal-session acceptance

**Per-bug definition of done**

1. Add the test that encodes `VC-Pn`; run it on the pre-fix tree and capture the **failing output** (red).
2. Apply the smallest fix that changes the business outcome, not the test.
3. Re-run the same VC (green) and the regression gates below.
4. Record evidence in the commit/PR: command, red output, green output, and any DB/provider-call counts.

**Regression gates (tiered)**

- Any code change: `npm run lint` + targeted `npx vitest run <touched test files>`.
- Behavior/logic change: Tier 1 + `npm run build`.
- Batch/milestone: `npm run lint && npm run test && npm run build`.
- Live-DB VCs (P1, P3, P7, P15): `npx vitest run --config vitest.integration.config.ts <file>` with `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`. P14 runs on embedded Postgres (`scripts/replay-migrations.js`).
- E2E VCs (P2, P9): `npx playwright test <spec>` with `.env.e2e`.

**Hard invariants (must not regress while fixing)**

- Anon key + a leaked order UUID ⇒ **zero PII** and **zero rider location**.
- Every refund path is exactly-once; no order ends in `cancelled + paid`.
- No fix disables tracking for the legitimate customer; P1/P2 must gate, not break the tracker.
- A VC that only greps source, asserts a migration contains a string, or passes before the fix is **not** acceptance.
