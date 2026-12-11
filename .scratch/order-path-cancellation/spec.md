# Order path + cancellation before rider

**Status:** ready-for-agent

**Date:** 2026-12-09

**Feature:** `.scratch/order-path-cancellation/`

## Problem Statement

go4bite is moving from one deployment per restaurant to one shared database serving many tenants at `/<slug>`, but the order path is still single-tenant at the data layer. Orders carry a nullable tenant while order items, payments, and customers carry none; customer phone numbers are unique across the whole database; idempotency keys are global; checkout can silently fall back to the deployment tenant; and online payments and webhooks verify only the deployment tenant's Razorpay credentials. A second restaurant would either leak order and customer data or take money that cannot be verified or refunded.

At the same time, the amended cancellation promises are not implemented. Cancellation math still uses a flat environment fee that defaults to zero, deducts the gateway fee from customer refunds, and lets the owner cancel after Accept. There is no Reject at the bell and no Unable-to-Fulfil. Auto-cancel anchors on creation time and can charge a fee for the restaurant's failure. Customers cannot see the fee and refund before confirming, and the amounts can differ from what is applied.

So the first vertical slice must make the order graph tenant-correct and the cancellation money rules true before riders, batching, unreachable, billing, or onboarding are built.

## Solution

Two tenants can each serve their storefront, take an online or COD order, and ring their own owner bell without seeing or touching the other's order, customer, payment, or money. Every order belongs to exactly one tenant: checkout resolves the tenant from the path and fails closed, order creation refuses a missing or mismatched tenant, child rows inherit the parent order's tenant, and the same phone at two tenants is two customers with per-tenant idempotency.

Online payments are verified and captured under the order tenant's own Razorpay credentials, and refunds are executed against the same account. The owner bell is a 30-second release window followed by a five-minute accept-or-reject ring: Accept is refused outside the ring, Reject requires a reason and refunds in full, and Dismiss changes nothing.

A customer cancel is free and fully refunded until Accept. After Accept, before any rider, the customer pays exactly one deduction — the tenant's cancellation fee, flat or percentage of food value excluding GST, default 40% — while the merchant absorbs the gateway fee. Owner Reject, Unable-to-Fulfil, dashboard cancel before Accept, and every auto-cancel are full refunds with no customer fee. The cancel confirmation shows the exact fee and refund before the customer confirms, and the order page shows the same numbers afterwards. Auto-cancel rings out five minutes after release and is a full refund.

The slice is proven by a two-tenant live-database suite that drives the real server actions, webhook route, and auto-cancel function with both tenants' data present.

## User Stories

1. As a customer, I want my order, its items, its payment, and my customer record to belong to the restaurant I ordered from, so that my order never appears under another restaurant.
2. As a customer who orders from two restaurants, I want my phone to be a separate customer identity at each, so that neither restaurant can see the other's history for me.
3. As a customer, I want a forged restaurant id or slug in my request to be ignored, so that I always pay the restaurant whose site I am on.
4. As a customer, I want checkout to stop when the restaurant cannot be resolved, so that I never pay into an unknown or suspended tenant.
5. As a customer, I want the menu, offers, tax settings, and delivery origin to come from the restaurant I am ordering from, so that my total matches that restaurant's menu.
6. As a customer, I want a menu item from another restaurant to be rejected, so that a tampered cart cannot buy cross-tenant items.
7. As a customer, I want retrying the same checkout to return my existing order, so that a double click cannot create a duplicate.
8. As a customer, I want the same retry key at another restaurant not to block my order here, so that tenants never share checkout state.
9. As a customer, I want my online payment verified against the restaurant's own Razorpay account, so that the money reaches the merchant I ordered from.
10. As a customer, I want my order to become paid and confirmed only after the server verifies capture, so that a client cannot mark an unpaid order paid.
11. As a customer, I want to cancel free of charge until the owner accepts, through the release window and the ring, so that I am never charged before the kitchen commits.
12. As a customer, I want the cancel screen to show the exact fee and refund before I confirm, so that there is no surprise deduction.
13. As a customer, I want the order page after cancellation to show the same fee and refund I saw in the preview, so that the amounts are trustworthy.
14. As a customer, I want the cancellation fee to be the only deduction after Accept, so that the payment-gateway fee is never passed to me.
15. As a customer, I want an owner Reject, Unable-to-Fulfil, auto-cancel, or dashboard cancel to refund me in full, so that I am not charged for the restaurant's failure.
16. As a customer with a COD order, I want a cancellation to close the order without chasing a fee that was never collected, so that the flow is honest.
17. As a customer, I want my refund executed against the restaurant's payment account, so that it does not fail or come from the wrong merchant.
18. As a customer, I want tracking, cancel preview, and phone order lookup to treat another tenant's order id as not found, so that guessing an id reveals nothing.
19. As a customer, I want no "plus payment gateway charges" copy anywhere, so that the tracker and checkout match the actual refund policy.
20. As a customer, I want the cancel confirmation to behave the same during the release window and the ring, so that I do not have to reason about timers.
21. As an owner, I want an order to become visible and acceptable only after the 30-second release window, so that the customer gets their free-cancel moment first.
22. As an owner, I want Accept refused inside the release window with a clear message, so that I cannot accept an order the customer can still cancel for free.
23. As an owner, I want a five-minute ring after release, so that I know exactly how long I have to accept or reject.
24. As an owner, I want Accept refused after the bell, so that I cannot accept an order that is due to auto-cancel.
25. As an owner, I want to reject a released confirmed order with a reason, so that I can decline an order I cannot make and refund the customer fairly.
26. As an owner, I want Reject to refund the customer in full, so that declining at the bell costs me only the gateway fee.
27. As an owner, I want Dismiss on the bell to leave the order unchanged, so that closing the popup is not an accidental cancellation.
28. As an owner, I want a concurrent Accept, Reject, or auto-cancel to produce one winner, so that the order cannot end in two states.
29. As an owner, I want to set the cancellation fee as a flat amount or a percentage of food value excluding GST, so that my fee reflects my food risk.
30. As an owner, I want a fresh tenant to default to 40% of food value, so that I am protected without configuring anything.
31. As an owner, I want a 100% percentage fee capped at the food subtotal, so that the fee never consumes delivery or tax money.
32. As an owner, I want a flat fee capped at the order total, so that the customer refund never goes negative.
33. As an owner, I want the fee charged only on customer-caused cancellations after Accept, so that a free cancel, Reject, Unable-to-Fulfil, dashboard cancel, or auto-cancel never pays me a fee.
34. As an owner, I want the applied fee stored on the order, so that I can reconcile my cancellation revenue.
35. As an owner, I want no raw cancel action after Accept, so that I cannot abandon a committed order through an accidental button.
36. As an owner, I want Unable-to-Fulfil to require a reason and a second confirmation, so that the costly owner-caused exit cannot be triggered by one tap.
37. As an owner, I want Unable-to-Fulfil to refund the customer in full and record who declared it and why, so that the failure is auditable.
38. As an owner, I want Unable-to-Fulfil available only on accepted preparing or ready orders with no rider, so that it respects the Accept and Dispatch boundaries.
39. As an owner, I want the dashboard cancel before Accept to be a full refund and refused after Accept, so that the generic status endpoint cannot bypass the bell rules.
40. As an owner, I want unaccepted orders to auto-cancel with a full refund five minutes after release, so that abandoned orders do not hold money or stock.
41. As an owner, I want stale accepted unassigned orders to auto-cancel with a full refund, so that a kitchen failure is not charged to the customer.
42. As an owner, I want COD auto-cancels to create no refund, so that the ledger reflects that no money moved.
43. As an owner, I want the settings form to round-trip my fee type and value, so that my policy survives reloads.
44. As an owner, I want cross-tenant Accept, Reject, Unable-to-Fulfil, and status changes to report not found, so that another restaurant's order cannot be touched.
45. As an owner, I want my session tenant asserted against the path and order tenant, so that a session minted elsewhere cannot act on my tenant.
46. As the platform operator, I want every refund verified and executed with the order tenant's credentials, so that the platform never funds or misroutes order money.
47. As the platform operator, I want an event signed with one tenant's webhook secret rejected on another tenant's payment, so that a wrong or leaked secret cannot move an order.
48. As the platform operator, I want unknown orders and tenant mismatches refused before any state change, so that malformed or malicious webhooks are inert.
49. As the platform operator, I want two-tenant isolation proven with both tenants' data present, so that an empty-database pass cannot hide a leak.
50. As the platform operator, I want the order-graph migrations additive and restaurant-neutral, so that no tenant is baked into the schema.
51. As a developer, I want the tenant-scoping gate to cover the order surfaces and a regression guard against post-Accept owner cancel, so that the old behavior cannot return unnoticed.
52. As a developer, I want the same idempotency key to be unique per tenant, so that one tenant's retries never collide with another's.
53. As a developer, I want generated database types regenerated after the schema change, so that the order graph stays type-safe.
54. As a developer, I want the auto-cancel function tested against its real SQL with the 30-second scheduler, so that the bell timing is not only unit-mocked.
55. As a developer, I want the payment and webhook approval recorded before those files change, so that the safety boundary is explicit.

## Implementation Decisions

### 1. Tenant-owned order graph

- Add an indexed `restaurant_id` foreign key to order items, payments, and customers. The orders table already carries it; this slice treats a null order tenant as a bug and never creates one. Schema-level NOT NULL and the RLS lockdown remain S6.
- Child rows inherit the parent order's tenant at creation, and child reads are scoped through the parent order or tenant.
- Replace the global customer-phone uniqueness with `(restaurant_id, phone)`, and update the order-insert customer upsert to use the order's tenant. The same phone at two tenants becomes two customers.
- Replace the global order idempotency uniqueness with `(restaurant_id, idempotency_key)`. The replay lookup and the app-side pre-check are tenant-scoped. The same key at A and B creates one order each; a replay within A returns A's order.
- Extend the order-creation RPC with a server tenant argument. A missing tenant is refused, and a payload tenant that disagrees with the request tenant is refused. Child rows are inserted under that tenant.
- Add the order tables to the tenant gatekeeper and the order-creation RPC to its tenant RPC allow-list.
- Backfill only from unambiguous parent relationships. Migrations are additive and restaurant-neutral; no drops and no destructive data changes.

### 2. Checkout and read paths

- The path tenant is the only tenant source. A slug-routed checkout that cannot resolve its tenant fails closed; the deployment-tenant bridge applies only to apex requests. Body or query `restaurant_id` and `slug` overrides are ignored.
- Pricing reads menu items, offers, tenant settings v2, the tax profile, and restaurant coordinates scoped to the order tenant. Delivery-fee slab values remain deployment-global in this slice; that limitation is recorded in the ticket outcome rather than expanded silently.
- COD orders are created as `confirmed`. Online orders are created as `created` and become `confirmed` with a server-written `paid_at` on verified capture.
- Cancel preview, phone order list, tracking, and owner order reads are tenant-scoped. An order id from B accessed under A is "not found".

### 3. Per-tenant payment capture

- Credential resolution is by order tenant. Environment keys remain only the deployment tenant's fallback; they are not a platform-wide fallback and do not authorize another tenant.
- The customer payment callback is verified with the order tenant's key secret. A signature made with another tenant's keys is rejected.
- The webhook resolves the order tenant read-only from the Razorpay order or payment id, loads that tenant's webhook secret, verifies the signature, and only then processes with the expected tenant asserted. Unknown orders, tenant mismatches, and bad signatures make no state change.
- The server-written capture time is preserved; no client supplies it.
- These payment and webhook edits are approval-gated. Approval is recorded before work starts; if it is refused, tenant B's online-payment demo is blocked, never faked.

### 4. Owner bell

- Release anchor: `COALESCE(paid_at, created_at)` for online orders, `created_at` for COD. The release window is 30 seconds. The bell rings for a fixed five minutes in v1.
- Accept is allowed only on a released `confirmed` order and only before the bell expires. Accept inside the release window and after the bell is refused with a stable, clear message. The Accept write is conditional so a concurrent transition has one winner.
- Reject is a bell action on a released `confirmed` order. A reason from a short list is required. It records owner attribution, cancels the order, and refunds in full for online orders; COD has nothing to refund. Dismiss changes no state. Reject is available in the web bell and the Electron popup.
- The owner session tenant is asserted against the path and order tenant at the action boundary. There are no auth-module edits in this slice; if the assertion cannot be made at the boundary, work stops and asks.
- Only the bell's Accept and Reject act on a confirmed order. After the bell, the order is left to auto-cancel.

### 5. Cancellation policy

- The cancellation fee setting becomes a type plus a value: `flat` or `percentage`, defaulting to `percentage` 40. A fresh tenant resolves to 40% of the discounted food subtotal excluding GST.
- The policy loader returns `{ type, value }` and fails open to `{ percentage, 40 }` on a missing or invalid setting, so cancellation never hard-fails on a settings read.
- Percentage: clamp the discounted food subtotal × value / 100 to the range 0 through the food subtotal. Flat: clamp the value to the range 0 through the order total. Stage 0 is always zero. The fee applies only when `cancelled_by = customer`.
- The fee is a single rupee amount, treated as GST-inclusive for customer-facing math in v1; no GST line and no split are shown.
- The applied fee is stored on the order alongside the existing cancellation stage and refund amount. The preview and the actual cancel call use the same policy and the same calculation.
- The customer preview shows exactly the fee and the refund before confirmation; the order page afterwards shows the same numbers; no gateway-fee line appears anywhere.

### 6. Stages and refunds

- Stage 0 means "not accepted", covering the release window and the bell. Stage 1 means "accepted, no rider". Stages 2 and 3 stay defined but dormant in this slice; the resolver keeps them for the rider slice.
- The stage resolver takes the server-recorded acceptance time; no client timestamp is trusted.
- refund matrix:

| Actor | When it applies in this slice | Customer fee | Refund |
|---|---|---|---|
| Customer | Stage 0: not accepted, during release window or bell | none | full captured amount |
| Customer | Stage 1: accepted, no rider | tenant policy fee | paid amount minus the fee |
| Owner Reject | Released confirmed order at the bell | none | full |
| Owner Unable-to-Fulfil | Accepted preparing or ready, no rider | none | full |
| Dashboard/admin cancel | Before Accept only | none | full |
| Auto-cancel at the bell | Unaccepted past release plus five minutes | none | full |
| Auto-cancel of a stale unassigned order | Accepted preparing or ready past its prep deadline plus grace | none | full |
| COD, any allowed cancel | Any stage available in this slice | not collectible | no refund; nothing was captured |

- "Full" means the captured residual: the full amount paid minus anything already refunded. The gateway fee is never part of the customer's math.
- Refund execution, recovery, and webhook close-out stop netting the gateway fee; they execute the stored cancellation refund amount as-is.
- Refund provider credentials resolve from the order's tenant, including the recovery path.
- COD cancellations create no refund and no collectible fee in v1; the order closes.

### 7. Post-Accept exits

- Remove `cancelled` from the generic owner and dashboard transition map for preparing, ready, and out_for_delivery.
- Add Unable-to-Fulfil for accepted preparing or ready orders with no rider. It requires a reason and a second confirmation, records the declaring operator, reason, and time, cancels the order, and refunds in full. Before Accept, Reject is the exit; Unable-to-Fulfil is not offered. With a rider or after Dispatch, it is out of scope in this slice.
- Dashboard and admin cancel remain available only before Accept and are full refunds. They are refused after Accept. Platform-admin force-cancel is not in this slice.
- Reject and Unable-to-Fulfil are never one-tap actions; the generic order-status surface no longer offers a raw post-Accept cancel.

### 8. Auto-cancel

- Unaccepted confirmed orders auto-cancel when the server time is past `COALESCE(paid_at, created_at) + 30 seconds + 5 minutes`.
- The auto-cancel writes `cancelled_by = auto`, stage 0, a full refund amount for paid online orders, and `requires_refund`. COD becomes failed with no refund.
- Abandoned unpaid online `created` orders keep the cleanup at a fixed five minutes and are tenant-scoped.
- Stale unassigned accepted preparing or ready orders keep the prep-deadline rule but become full refunds with no fee, because the owner caused the failure.
- `auto_reject_minutes` stops being a runtime input; the window is fixed at five minutes in v1 and the column remains for a future setting. The 10-minute floor and the fee subtraction are deleted.
- The existing 30-second scheduled job is reused; the late-capture revive path stays.

### 9. Interfaces and contracts

- Owner exits: `ownerRejectOrder(orderId, reason)` and `ownerUnableToFulfil(orderId, reason)`. Stable refusals cover "inside the release window", "after the bell", "reason required", "not found under this tenant", and "state changed concurrently".
- The cancellation policy loader is keyed by tenant id and returns `{ type, value }`. Refund computation takes the policy, the actor, the stage, and the order's stored money fields, and returns the fee, the refund, and any kept delivery (kept delivery remains zero in stages 0 and 1).
- Preview returns stage, total, fee, and refund. Cancel returns the stored stage, fee, and refund. The two must agree.
- The order-creation RPC accepts the server tenant; any payload tenant is validated, never trusted.
- The gatekeeper's order RPC entry injects the tenant, and the order tables join its tenant table set.
- New order audit fields: the applied cancellation fee, and the Unable-to-Fulfil operator, reason, and time. Existing cancellation stage, cancelled-by, cancel reason, and refund amount fields are reused.

### 10. Verification and safety

- Do not enable the static gate for the order tables in the first migration ticket. The isolation-suite ticket enables the S1 order surfaces and the tenant RPC, and allowlists the remaining order-surface debt by phase.
- Add a regression guard that fails if a raw owner cancel from preparing, ready, or out_for_delivery is reintroduced.
- Every slice change runs lint, typecheck, the touched tests, the DB suite, the build, static verification, and database-type regeneration.
- No live deployment probing. The demo uses localhost, a throwaway Supabase instance, and Razorpay test keys; automated tests use deterministic provider fakes.

## Testing Decisions

A good test drives the feature at the highest seam that can exercise it and asserts externally observable outcomes: the order row and its child rows, the stored stage, fee, and refund, the payment status, the provider calls, and the action response. It does not assert private helper internals, raw query shapes, or regexes over migration source. Each money test uses a tenant-specific policy and a captured payment, and asserts that the preview, the stored entitlement, and the provider refund agree to the paise. Every isolation test runs with both tenants' data present; an empty database is not proof.

**Primary seam: live-database integration at the server-action, route-handler, and SQL boundary.** Reuse the existing integration runner against a throwaway Supabase, with serial files and a two-tenant fixture. Covered modules: order creation and checkout, cancel preview, customer cancel, owner Accept and Reject, Unable-to-Fulfil, dashboard cancel, refund execution and recovery, payment verification and the Razorpay webhook route, and the auto-cancel SQL function. Auto-cancel is invoked as the real SQL function inside a transaction with backdated orders and rolled back after asserting; this is the same live-database seam, not a mocked scheduler. Razorpay is a deterministic fake injected at the provider module boundary, and the webhook is called with a signed body built from the tenant's own secret. The two-tenant fixture provisions A and B, seeds menus with identical item names, gives each a distinct fee policy and distinct fake payment credentials, and places the same phone at both; cleanup deletes by tenant in foreign-key-safe order.

**Supporting seam: pure unit tests for cancellation policy and stage math.** Extend the existing cancellation table to cover fee type, percentage and flat clamping, the stage-0 zero rule, actor attribution, and preview/cancel agreement at the function level. Keep this small; do not duplicate the integration money matrix.

**Regression seams.** The tenant-scoping static gate gains the order tables and the tenant-aware order RPC. A guard fails if a raw post-Accept owner cancel returns. Lint, typecheck, build, and database-type regeneration run as usual.

Prior art:
- `src/tests/integration/tenancy/menu-isolation.test.ts` and `tenant-helpers.ts` for provisioning two tenants and asserting A-versus-B isolation.
- `src/tests/integration/cod/create-order.test.ts` and `src/tests/integration/cod/owner-lifecycle.test.ts` for driving real server actions against the database with mocked sessions and request headers.
- `src/tests/integration/settings/auto-cancel-refund.live.test.ts` for invoking the auto-cancel SQL function in a transaction with backdated rows.
- `src/tests/unit/cancellation.test.ts` for the stage and fee table.
- The Razorpay webhook route tests for signed-payload and no-state-change assertions.

There is no Playwright E2E seam in this slice. The existing suite is tenant-unaware and the slice leaves the browser suite to S6; the scripted demo in the slice remains a manual acceptance step.

## Out of Scope

- Riders, rider memberships, offers, dispatch, pickup codes, delivery, stage 2/3 settlement, and returns (next slice).
- Customer-unreachable and the COD prepaid-only runtime rules beyond creating COD orders (later slice).
- Accounts and auth minting, self-serve onboarding, and `provision_tenant` redesign (later slice). This slice uses the existing owner session and asserts the path tenant at the action boundary.
- Plans, usage caps, grace and lock, and renewal UI. Billing stays off.
- Batching; the columns stay untouched.
- Per-tenant delivery-fee slab values; they remain deployment-global in this slice.
- Platform-admin force-cancel UI and the audit surface.
- Petpooja and POS callbacks.
- RLS and NOT NULL lockdown, static-gate expansion beyond the S1 order surfaces, branding, PWA, and the Playwright suite.
- Splitting GST out of the cancellation fee; v1 treats it as one GST-inclusive amount.
- Destructive migrations, column drops, and file deletion or moves.

## Further Notes

- Decision precedence: ADR-0012 amends ADR-0002 and ADR-0003, and supersedes the gateway-fee pass-through in ADR-0009 and ADR-0011. The upstream sync ledger classifies cancellation, refund, and returns as reference-only. Where the upstream code and this spec disagree, this spec and the ADRs win.
- The payment and webhook files are approval-gated. Approval is recorded before that ticket starts; the auth modules are not touched. If the boundary tenant assertion proves impossible, stop and ask.
- Known limitation: delivery-fee slab values remain deployment-global, so totals are not fully tenant-configurable until the delivery-fee decision is implemented.
- Definition of done: the scripted demo runs from a clean throwaway environment with two tenants, tenant B's payment captured under B's keys, the 30-second release and five-minute bell observed, stage 0 and stage 1 cancels correct, Reject, Unable-to-Fulfil, dashboard cancel, and auto-cancel all full refunds, COD producing no refund, cross-tenant ids not found, the preview matching the applied refund, and same-key idempotency independent per tenant. The A-versus-B suite and money matrix are green with no skipped money tests, and the payment approval was recorded before the payment work started.
- Terminology: the release window is not the billing grace period; auto-cancel is the outcome and auto-reject window is the owner's five-minute decision window; Unable-to-Fulfil is the audited owner-caused exit, not a cancel button.
- Migration ordering: additive columns, backfill, and unique-index replacements first; the static gate later; no NOT NULL or RLS changes in this slice.

## Amendments recorded during implementation (2026-12-11)

These are the decisions the code made where the spec left a choice open, so the
spec and the implementation stay aligned.

- **Session tenant (S1-04):** the admin session is still global
  (`signAdminSession()` carries `{ role, token_version }`, no `restaurant_id`).
  S1 asserts the **path tenant against the order tenant** at the action boundary
  and treats cross-tenant ids as not found. The session-level tenant claim is
  deferred to the accounts/auth slice, as the spec already allows.
- **Stage resolution (S1-07):** stage comes from the server-recorded
  `accepted_at`, not a wall-clock window: `out_for_delivery` → 3, rider → 2,
  accepted → 1, otherwise 0. Stages 2/3 stay dormant.
- **Gateway fee (S1-07):** the merchant absorbs the provider fee in every path.
  `resolveStageRefundAmountPaise` and the provider-fee lookup are deleted; refund
  execution, both recovery paths, and the webhook handler share
  `resolveRefundAmountPaise` (stored amount clamped to the captured residual).
- **Post-Accept exits (S1-06):** `cancelled` is removed from the generic
  transition map for `preparing`, `ready`, and `out_for_delivery`. The audited
  `ownerUnableToFulfil(orderId, reason)` is the only post-Accept owner exit, and
  it stores `utf_at`, `utf_by`, `utf_reason`.
- **Auto-cancel (S1-08):** unaccepted `confirmed` orders cancel at
  `COALESCE(paid_at, created_at) + 30 seconds + 5 minutes` with an
  `accepted_at IS NULL` guard. `auto_reject_minutes` is no longer read at
  runtime; the column and default remain for a future setting.
- **Demo seam (S1-09/S1-10):** the scripted demo is the verbose live A-vs-B
  suite, run with `npm run demo:s1 -- --confirm-throwaway`; it tees a transcript
  to `.scratch/s1-demo-transcript.txt`. No Playwright seam is added.
