# go4bite-code → go4bite-saas issue adoption plan

Date: 2026-12-19
Status: **implementation in progress** — workstream 1 (#110) and the page-load workstream
(#133–#138) plus workstream 2 (action-queue #157–#160/#150), #146 rider APK in-app nav
latency, and #155 Terminal earnings parity are implemented and tested in the working tree;
see "Implementation status" below.
Plan content is otherwise unchanged.
Source repo analyzed: `E:\desktop\go4bite\go4bite-code` (`Repobolt32/go4bite`, GitHub Issues).
Target repo: `E:\desktop\go4bite-saas` (`master` at `8a654372`, plus untracked local notes).

This is a read-only triage of the **27 open GitHub issues** in `Repobolt32/go4bite`,
deciding which are tenant-independent and should be adopted here.

## Implementation status (2026-12-19)

- **Done in working tree (uncommitted):** #110 rider bell lag; page-load #133 (measurement
  harness), #134 (admin layout snapshot), #135 (owner dashboard snapshot + route), #136
  (parallel admin page/report reads, tenant-scoped `getDailyReport`), #137 (lazy settings
  tab forms), #138 (sampled web-vitals metric sink); action-queue #157–#160/#150 (abortable
  GET routes `/api/admin/orders`, `/api/admin/batch-recommendations`,
  `/api/admin/lost-batch-alerts`, `/api/admin/pending-returns`,
  `/api/admin/orders/[orderId]/pickup-code`, `/api/admin/riders/[riderId]`,
  `/api/rider/dashboard`; stale-poll mutation guard, rider 10 s refresh, fetch-based
  component/page/route/reader tests); #146 rider APK in-app nav latency (shared
  `authenticateRiderGetRequest` gate, abortable `/api/rider/history` and
  `/api/rider/earnings` routes, tenant-scoped history/earnings readers,
  `withAbortTimeout`, History/Earnings error+Retry UI, Earnings single-flight/backoff/
  visibility polling, rider dashboard abortable history fetch; 10 test files / 274 tests);
  #155 Terminal earnings parity (`computeRiderStats` includes payable cancelled-after-
  pickup legs using `isSettlementPayableCancellation` + `computeSettlementBreakdown`,
  `updated_at` window, tenant-filtered order reads, return-leg pay 0; 4 test files / 170
  tests, plus Playwright `rider-terminal-earnings.spec.ts` passing with `--no-deps`; full
  Playwright suite has pre-existing serial-global failures).
- **Remaining:** #139 operator live verification (no code); #113 ratings aggregate;
  #126/#152/#153 report date range; #5 rider speed/tracker.
- **Notes:** saas's tree is uncommitted; the "go4bite-saas current state" lines in the
  per-workstream sections below describe the pre-implementation state.
  `docs/agents/current-work.md` is updated with all completed batches.

## Summary

- **27 open issues** in go4bite-code.
- **14 are tenant-independent adoption candidates** for go4bite-saas, collapsing into
  **6 workstreams**.
- **13 are not adoptable** (repo-specific E2E suite/CI, agent factory, live deploy
  verification, or manual device work).
- Most of the 14 are already implemented on go4bite-code's `main` (or its local
  working tree), so adopting usually means **port + tenant adaptation**, not re-implement.
  Only **#113** (ratings aggregate) is still unimplemented there.
- Of the 14: 4 are spec/reference issues (#132, #146, #154, #5), 1 is a post-change
  verification task (#139), 8 are implementation tickets already done in go4bite-code
  (#133–#138, #155, #110), and 1 is an unimplemented implementation ticket (#113).
- No files were changed in either repo while producing this triage.

## How the 27 open issues were classified

### Adopt (tenant-independent; 14 issues / 6 workstreams)

| Workstream | Open issues | go4bite-code state | go4bite-saas state |
|---|---|---|---|
| 1. Page load performance | #132 (spec), #133–#138 (tickets), #139 (verification) — **8** | #133–#138 merged (`8716cc8`); #139 live verification pending | Absent |
| 2. Rider APK in-app nav latency | #146 (spec) — **1** (children #147, #149, #151 closed & merged in `1c3b9fd`; #150 closed & merged with #157 in `dcba083`) | Merged | Absent |
| 3. Rider Terminal earnings parity | #154 (spec), #155 (ticket) — **2** | #155 merged (`ad818a1` / `24e1fa6`) | Partial (see workstream 3) |
| 4. Rider new-order bell lag | #110 — **1** | Merged locally (`0bc437b`, ahead of origin) | Absent |
| 5. Owner ratings aggregate | #113 — **1** | Open; not implemented | Identical old behavior |
| 6. Rider speed & customer-tracker reliability | #5 (spec) — **1** (children #6–#11 closed & merged Dec 6) | Merged | Absent |

### Not adopted (13 issues)

| Issue | Why not |
|---|---|
| #156 | Live-deploy verification of go4bite-code's own production alias (`go4bite.vercel.app`); not portable product code |
| #148 | Manual on-device isolation of the Android WebView request-queue stall; diagnosis applies conceptually but there is no code to port |
| #131 | Audit of go4bite-code's own unit suite; saas would need its own audit |
| #130, #94 | Agent-factory retros for go4bite-code's CI/automation; saas removed its agent pipeline 2026-12-15 |
| #87, #86, #85, #84, #83, #82, #4, #3 | E2E residuals/flakes for go4bite-code's Playwright suite and CI; #82's target spec was deleted; saas has a different (manual/gated) E2E setup |

## Workstream details

For each: what go4bite-code did (commit evidence), what saas currently has (file evidence),
and the tenant adaptations required before porting.

---

### 1. Page load performance — #132, #133–#139 (8 issues)

**go4bite-code implementation (merged `8716cc8`, branch `feat/132-page-load-latency`):**
- `30fc97b` (#133) — read-only `scripts/measure-page-load.mjs` + `scripts/lib/measure-page-load-lib.mjs`,
  `npm run perf:measure`.
- `923b912` (#134) — `getAdminLayoutSnapshot` / `adminLayoutRead.ts`; one snapshot action per
  layout mount and per 15 s tick.
- `14f91e8` (#135) — `ownerDashboardRead.ts`, `GET /api/admin/dashboard-snapshot`,
  `getOwnerDashboardSnapshot`, `PlanUsageBanner` snapshot wiring.
- `54da281` (#136) — parallelize independent admin page reads after auth
  (`/admin/orders`, daily report).
- `dd81703` (#137) — `SettingsTabForms.tsx` with `next/dynamic` per tab.
- `80d9194` (#138) — `lib/metrics.ts`, `lib/metricReporter.ts`, `app/api/metric/route.ts`,
  sampled PII-free web-vitals sink; tests.
- `967fbad` — `docs/plans/2026-12-18-spec-132-page-load-VERIFICATION-REPORT.md`.
- #139 remains open as live-deploy before/after verification on go4bite-code's production.

**go4bite-saas current state (all absent):**
- `src/app/admin/layout.tsx` calls `getTodayCancelledOrders`, `getConfirmedOrders`,
  `getAutoCompletedOrders` on mount and again on each 15 s poll
  (around lines 148–204) — serial, separate Server Actions.
- `src/components/owner/OwnerDashboardClient.tsx` calls `getBatchRecommendations`,
  `getLostBatchAlerts`, `getPendingReturnOrderIds`, `getOrdersForOwner` on mount and
  polls them again every 15 s (lines ~64–185); `PlanUsageBanner` adds another call.
- `src/app/admin/orders/page.tsx` runs auth, then the orders query, then `app_settings`
  serially; `src/app/actions/reportActions.ts` `getDailyReport()` runs today's and the
  7-day query serially **and currently has no tenant filter**.
- `src/app/admin/settings/page.tsx` statically imports all form components.
- `src/app/web-vitals.tsx` logs to console only (`useReportWebVitals`).
- No `scripts/measure-page-load.mjs`, no `perf:measure` script in `package.json`.

**Tenant adaptations / risks:**
- Snapshot actions must resolve the tenant and scope through `tenantDb(tenantId)` or
  `.eq('restaurant_id', tenantId)`; code's read modules are unscoped.
- Admin auth here is account-based (`requireAdminSession` / `verifyAdminSession` with
  `accounts` + `restaurant_members` tokens, `__Host-admin_session`), not role-secret.
  Keep one session check per snapshot; do not weaken revocation.
- #133 harness: routes are path-prefixed here (`/<slug>/admin/orders`, …) and session
  minting must follow `src/tests/e2e/authTokens.ts` (or equivalent account/membership
  token logic) — it cannot copy go4bite-code's role-secret derivation.
- #137 settings: saas has an extra `payout` tab (note-only, links to delivery) and passes
  server-fetched `coords` to the location form; `activeTab` union has 8 values.
- #136 and the report range port below must first tenant-scope
  `reportActions.getDailyReport()` — it currently queries all tenants' orders.
- `/api/metric` stays an apex route (`api` is a reserved first segment) — no slug rewrite.
  Payload includes the route; confirm whether to normalize the slug out of the route string.

---

### 2. Rider APK in-app navigation latency — #146 (1 open issue)

**go4bite-code implementation (merged `1c3b9fd`, branch `fix/146-rider-apk-nav-latency`):**
- `1d768c5` / `05eb65a` (#147) — abortable History read (`lib/riderHistoryRead.ts`,
  `GET /api/rider/history`) + History error/Retry UI.
- `92ea271` / `60ca1e9` (#149) — abortable Earnings read (`lib/riderEarningsRead.ts`,
  `GET /api/rider/earnings`) + Earnings error/Retry UI.
- `785154d` / `73b1011` (#151) — single-flight + exponential backoff for Earnings polling.
- `a7d9443`, `f4ce8a6` — review fixes + E2E regression specs.
- Shared: `lib/riderGetAuth.ts` (Bearer token + optional `riderId` match, `NO_STORE_HEADERS`),
  `lib/withTimeout.ts` usage; `GET /api/rider/dashboard` also exists.
- #150 (closed; merged with #157 in `dcba083`) covers the dashboard 10 s refresh route. #148 remains open as the manual
  device isolation task.

**go4bite-saas current state:**
- `src/app/rider/dashboard/page.tsx` still calls Server Actions
  (`getRiderDashboardData`, `getRider24HHistory`, `getRiderEarningHistory`) wrapped in
  client-side `withTimeout` (`src/lib/withTimeout.ts` exists — 10 s dashboard, 8 s history).
- Only `src/app/api/rider/location/route.ts` exists under `src/app/api/rider/`.
- `src/components/rider/HistoryView.tsx` / `EarningsView.tsx` lack error/Retry flows
  and single-flight/backoff polling.

**Tenant adaptations / risks:**
- New GET routes must authenticate the rider **and** enforce active tenant membership:
  saas's `verifyRiderToken` is identity-only (membership epoch is parsed but not
  enforced); use `requireRiderMembership()` semantics for tenant data reads.
- `readRider24HHistory` / earnings reads in go4bite-code use unscoped `supabaseAdmin`.
  Here they must resolve the rider's active membership tenant and scope orders/returns
  by `restaurant_id` (or `tenantDb`), preserving S2-11 cache tenancy rules.
- Keep the existing `withTimeout` server-side bounds in `riderActions.server.ts` and the
  30 s history TTL client cache; abortable routes layer on top, not replace membership checks.
- Earnings composition here differs from go4bite-code — see workstream 3 before porting
  `riderEarningsRead.ts` verbatim.

---

### 3. Rider Terminal earnings parity — #154 (spec), #155 (ticket)

**go4bite-code implementation (`ad818a1`, merged `24e1fa6`):**
- `computeRiderStats` now composes today/week earnings with
  `computeSettlementBreakdown`: delivered + paid cancelled-after-pickup +
  confirmed return-leg (`status = 'returned'`, windowed by `confirmed_at`), IST
  day/Monday week windows, counts/distance stay delivered-only.
- New unit + integration coverage (`rider-dashboard-stats.test.ts` etc.).

**go4bite-saas current state:**
- `src/app/actions/riderActions.server.ts` `computeRiderStats(riderId, tenantId)` counts
  **delivered only** (one week query on `order_status = 'delivered'`).
- Meanwhile `src/app/actions/riderActions.server.ts` `getRiderEarningHistory` already
  includes cancelled rows (`cancellation_stage` not null) and returns via
  `src/lib/riderPayout.ts` `computeSettlementBreakdown` — so the Terminal card and the
  Earnings tab/settlement can disagree on cancelled-leg pay.
- `src/components/rider/TerminalView.tsx` renders `stats.todayEarnings` / `weekEarnings`.

**Important product divergence — do NOT port verbatim:**
- go4bite-code **pays return legs** (`return_leg_earning` when `status = 'returned'`).
- go4bite-saas policy is **ADR-0003/0005: a return leg is never paid**
  (`return_leg_earning` always 0; only the capped, evidenced penalty applies — see
  `src/lib/riderPayout.ts` comments and `SettlementReturnRow`, and
  `adminActions.ts`/`orderActions.ts` storing `return_leg_earning: 0`).
- Therefore adopt only the **"Terminal uses the same breakdown as Earnings/settlement"**
  principle and cancelled-after-pickup inclusion. Use saas's
  `isSettlementPayableCancellation` (stage 3, or stage 2 with `utf_at`) and
  `computeSettlementBreakdown`; keep return-leg pay at zero.
- Cancelled-leg inclusion should be windowed by `updated_at` (cancel clears
  `delivered_at`), with null/zero earning excluded.

**Tenant adaptation:**
- `computeRiderStats` already takes `tenantId`; new cancelled/returns queries must filter
  `restaurant_id = tenantId` (returns table is in `TENANT_TABLES`).
- Failure/timeout semantics: omit the stats payload on failure so the client keeps prior
  values (existing `getRiderDashboardData` uses `Promise.allSettled` + `withTimeout`).
- Decide separately whether 24h History should include paid cancelled trips (code's
  #115/#108 did; saas's `getRider24HHistory` is delivered-only today) — not required by
  #155's acceptance criteria.

---

### 4. Rider new-order bell lag — #110

**go4bite-code implementation (`0bc437b`, merged locally on go4bite-code main; docs `8b5380c`):**
- `scheduleRiderOrderPush` using Next.js `after()` with a non-request fallback; wired into
  `acceptOrder`, `markFoodReady`, `updateOrderStatus` (admin/owner paths).
- `riderPush.ts`: structured timing logs (no tokens/secrets).
- `usePushRegistration.ts`: native `pushNotificationReceived` listener emitting a
  foreground offer-refresh signal; listener cleanup on unmount.
- `OrderBroadcast.tsx`: immediate offer refresh on signal, preserving eligibility /
  hidden-tab / dedupe / 30 s poll fallback.
- Deployment docs for hosted-build `NEXT_PUBLIC_NATIVE_PUSH_ENABLED`.

**go4bite-saas current state (same three delays):**
- `src/app/actions/adminActions.ts:349`, `src/app/actions/ownerActions.ts:295,585`
  call `void notifyRidersOfOrder(orderId).catch(...)` fire-and-forget.
- `src/lib/riderPush.ts` fan-out works and already filters subscriptions by active
  membership via `tenantDb(tenantId)`; payload uses native FCM + web push, dead-token
  removal on 404/410.
- `src/hooks/usePushRegistration.ts` registers native push but has no
  `pushNotificationReceived` listener; `src/components/rider/OrderBroadcast.tsx` polls
  every 30 s only.
- `src/app/actions/orderActions.ts` already imports and uses `after()` (line 4/61) —
  precedent exists.

**Tenant adaptations / risks:**
- Keep `notifyRidersOfOrder`'s order→restaurant_id lookup and membership-filtered
  subscription fan-out unchanged; only wrap scheduling.
- Scheduling helper must be safe when called outside a request scope (fallback direct
  call), swallow/log errors, and never fail or delay the order transition.
- Foreground signal is client-local; the existing 30 s offer poll, hidden-page skip and
  visibility catch-up must remain.
- Device pre-flight items from the issue (hosted env flag, Firebase config in APK,
  native token rows in `push_subscriptions`) are deployment-level for saas too — the
  universal APK loads the hosted app, so `NEXT_PUBLIC_NATIVE_PUSH_ENABLED` is a Vercel
  build env, not an APK build value.

---

### 5. Owner ratings aggregate — #113

**go4bite-code state:** open, **not implemented** there either. Issue brief:
- Replace the 100k-row JS paging scan (`RATINGS_PAGE_SIZE = 1000`, `MAX_RATING_PAGES = 100`)
  with one SQL aggregate RPC (average only; threshold applied in SQL; count allowed
  internally for threshold; no comments/trend/distribution in owner payload).
- Composite index `(menu_item_id, created_at desc)`.
- RPC hardening: prefer `security invoker`; if definer, `set search_path = ''` with
  schema-qualified names; revoke execute from `public, anon, authenticated`; grant
  `service_role` only.
- Submission flow (`submitDishRatings`, including "order-verified only") unchanged.

**go4bite-saas current state:**
- `src/app/actions/ratingActions.ts`: `getDishRatingSummary` (public customer summary)
  and `getDishRatingBreakdown` (admin) both page `dish_ratings` in JS with the same
  constants; breakdown returns up to 3 raw `(rating, comment, created_at)` rows per dish.
- `src/components/admin/DishRatingsPanel.tsx` renders the raw comments.
- `supabase/migrations/20261018000300_create_dish_ratings.sql`: `dish_ratings` has
  `order_id`, `menu_item_id`, `rating`, `comment`, `created_at` — **no `restaurant_id`**;
  only `idx_dish_ratings_menu_item (menu_item_id)`; table is not in `TENANT_TABLES`.

**Tenant adaptations / pre-existing isolation issues to fix as part of this port:**
- Both reads are currently **unscoped**: `getDishRatingSummary` scans every tenant's
  ratings (keyed by global menu_item UUIDs), and `getDishRatingBreakdown` returns
  other tenants' dish names and comments to any authenticated admin. This is a
  cross-tenant read gap today.
- The new migration/RPC must be tenant-aware: either add `restaurant_id` to
  `dish_ratings` (backfill from `orders.restaurant_id` / `menu_items.restaurant_id`,
  add composite index `(restaurant_id, menu_item_id, created_at desc)`) and include it
  in the RPC filter, or join through `menu_items`/`orders` filtered by `restaurant_id`
  in the RPC. Confirm which fits `TENANT_TABLES` / static-gate rules.
- Customer summary path is unauthenticated: verify tenant scope comes from the request
  tenant (`getRequestTenant`) and never from client input.
- `getDishRatingBreakdown` must keep `verifyAdminSession()` first and return only the
  caller's tenant dishes.

---

### 6. Rider speed & customer-tracker reliability — #5

**go4bite-code state:** open spec (reference doc); child tickets #6–#11 closed and
merged on Dec 6 (commits `a04b43c` #7, `4d79558` #9, `3ba10bf` #8, `c46fb0f` #6,
`be440ff` #11, `6f4d600` ADR docs). None of those commits are in saas `master`
(they exist only on `source/*` remote refs).

**What they cover:**
- #8: single rider token verification per action — remove redundant rider-existence
  re-checks; touches `src/lib/auth.ts` and `riderActions.server.ts` (and
  `api/rider/location/route.ts`).
- #7: slim Deliver tap — spinner covers only `markOrderAsDeliveredRider`; dashboard
  stats refresh moves to background; skip GPS re-acquisition when a recent fix exists.
- #9: 60 s stationary heartbeat — time-based upload while parked, preserving the 25 m
  moving gate; spans JS hook + native Android `LocationSyncService.java` foreground
  service.
- #6: tracker poll failures show a reconnecting state and auto-retry.
- #11: tracer shows "recalibrating position" during the velocity-guard freeze (ADR-001
  in go4bite-code).

**Tenant adaptations / risks:**
- #8 touches `src/lib/auth.ts`, which is **approval-gated** in this repo per
  `CLAUDE.md`. Saas auth has since moved to S4 account/membership epochs
  (`verifyRiderToken` parses `tv`/`mtv`; `requireRiderMembership` is the strict gate),
  so re-derive the single-verify change against saas's current auth instead of
  cherry-picking; obtain approval first.
- #9 touches `android/app/src/main/java/com/resto/rider/locationsync/LocationSyncService.java`
  (present in saas) — tenant-independent, but needs an APK rebuild and device check.
- #6/#11 live in `src/app/track/order/[id]/page.tsx` + `OrderTracker.tsx`; saas tracker
  routes are slug-prefixed — keep tenant paths/session handling intact.
- #7 touches `src/app/rider/dashboard/page.tsx` + `useBackgroundLocation.ts`; keep
  saas's tenant-keyed caches and membership checks.

## Secondary: already-closed in go4bite-code, absent from saas

These are not among the 27 open issues, but they are recent tenant-independent
workstreams that were merged in go4bite-code and are absent here. Worth a separate port
decision.

1. **Server Action queue latency — #157 spec / #158, #159, #160 (+ #150)**
   - Merged `dcba083` (branch `fix/157-action-queue-latency`): owner order refresh,
     advisories/panels (`batch-recommendations`, `lost-batch-alerts`, `pending-returns`),
     pickup-code and rider-info panels move off Server Actions onto abortable GET routes
     (`/api/admin/...`, `/api/rider/dashboard`); stale-poll mutation-epoch guard;
     pickup confirm no longer blocked by a held dashboard refresh.
   - saas has only `/api/rider/location` and still uses Server Actions for all of these.
   - Tenant adaptation: admin GET routes need `requireAdminSession` + tenant resolution;
     rider dashboard GET needs membership gate; queries scoped via `tenantDb`.
2. **Owner report date-range selector — #126 spec / #152, #153**
   - Merged `6610c0b` (branch `feat/126-owner-report-date-range`): `lib/reportRange.ts`,
     range-scoped paginated `getDailyReport`, `ReportRangePicker` (`react-day-picker` v10),
     URL `searchParams` sync + `<Suspense>`.
   - saas `ReportClient` has no range selection and `getDailyReport()` takes no args —
     and, as noted above, is currently not tenant-scoped.
   - Tenant adaptation: scope `getDailyReport` to the request tenant first; add range
     bounds validation; no new tenant-specific values.
3. **#146's children (#147, #149, #151; #150 shipped with #157)** and **#5's children (#6–#11)** are
   covered inside workstreams 2 and 6 above (plus secondary item 1 for #150).
4. Other closed Dec 13 fixes in go4bite-code (#107, #108, #111, #115, #117, #120–#122)
   were **not audited** against saas; several overlap with saas's own S1–S4
   cancellation/settlement/penalty model and may conflict or already be covered. Audit
   before porting.

## Suggested adoption order

1. **#110 rider bell lag** — smallest, self-contained, low policy risk. Then **page load
   (#132–#139)** — pure performance, no money-policy conflict.
2. **Action-queue latency (#157–#160/#150)** — same performance theme, larger surface
   (admin GET routes, rider dashboard GET).
3. **Rider surfaces:** #146 nav latency, then #155 Terminal earnings (cancelled leg only;
   keep ADR-0003/0005 no-return-leg pay).
4. **#113 ratings aggregate** — includes the `dish_ratings` tenant-scoping fix.
5. **#126/#152/#153 report range** — after tenant-scoping `reportActions.getDailyReport()`.
6. **#5 rider speed/tracker** — largest; touches approval-gated `src/lib/auth.ts` and
   native Android.

## Verification per workstream (saas rules)

- `npm run lint`, `npm run typecheck`, `npm run test -- <touched files>`.
- `npm run verify:static` for tenant-scoping gates (new SQL RPCs and reads must pass;
  remove debt allowlist entries only in the change that converts them).
- `npm run build` for behavior changes; `npm run verify:build-secrets` / `verify:predeploy`
  as applicable.
- Migrations: additive, restaurant-neutral, chronological, registered in
  `scripts/apply_migrations.mjs` (latest saas migration is
  `20261213000004_webhook_ledger_tenant.sql`).
- Never delete/move files without explicit confirmation; approval required before
  changing the gated auth/payment/webhook files (`src/lib/auth.ts` etc. — see
  `CLAUDE.md`).
- Prefer behavior-level tests (outcomes + DB payloads), not source-text/regex assertions.

## References

- go4bite-code: `docs/agents/current-work.md` (live frontier and merged commits),
  `docs/plans/2026-12-18-spec-132-page-load-VERIFICATION-REPORT.md`,
  `docs/plans/2026-12-19-batch1-port-PLAN.md`, `docs/plans/2026-12-19-batch2-port-PLAN.md`
  (recent saas → go4bite-code port batches, for style/precedent).
- go4bite-code issues (open): #132–#139, #146, #148, #154, #155, #110, #113, #5, #156,
  #131, #130, #94, #87, #86, #85, #84, #83, #82, #4, #3.
- go4bite-code issues (recently closed, relevant): #147, #149, #150, #151, #152, #153,
  #157–#160, #6–#11, #126.
- saas: `docs/agents/current-work.md`, `.scratch/multi-tenant-saas/spec.md`,
  `docs/ADMIN-2FA.md`, `docs/DATABASE.md`.
