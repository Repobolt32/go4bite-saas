# GOAL — go4bite: Item 3 (Template Fixes) + Item 2 (Order Quota)

**Execution order: Item 3 (COMPLETE), then Item 2 (COMPLETE).** Item 1 (settlement handshake) is PARKED — out of scope.

- Branch: `fix/known-bugs-round-2` → `origin` = `https://github.com/Repobolt32/go4bite-new`
- Baseline: `npm run test` = 1231+ passed / 12 skipped; `npm run lint` = 0 errors / 23 warnings.
- Source spec: `docs/SPEC-GAP-REPORT-2026-09-27.md` §3 (item 3) + `docs/plans/2026-09-27-order-quota-plans.md` (item 2).

---

## PART A — Item 3: Template / Debrand / Clone Readiness (COMPLETED)

**Status: 100% COMPLETE & COMMITTED**

| # | Item | Status | Verified Evidence / Commit |
|---|------|--------|----------------------------|
| **A1** | OrderTracker phone fallback | **DONE** (`7a7d28d`) | Removed hardcoded phone fallbacks (`+919876543210` / `+91 98765 43210`) in `src/components/OrderTracker.tsx`. Replaced with `restaurant.phone` and hide-when-empty logic. Unit tests in `src/components/OrderTracker.test.tsx` assert no hardcoded phone renders. |
| **A2** | Cron Razorpay-skip guard | **DONE** (`e69e360`) | Added COD graceful-skip to `src/app/api/cron/reconcile-payments/route.ts` & `src/app/api/cron/recover-refunds/route.ts`: early `200 { ok: true, skipped: 'razorpay-not-configured' }` when keys are unconfigured. Unit tests in both suites pass. |
| **A3** | Gaya test fixtures | **DONE** (`b55c44f`) | Renamed all 6 `Gaya` fixtures to `Test City` across unit, integration, and E2E tests (`state-ux-failure-repros`, `failure-path-sweep`, `anon`, `rpc-lockdown`, `search-offline-fixes`, `batch-posthoc-merge`). `rg "Gaya" src/` = 0 hits. |
| **A4** | Settings consolidation | **DONE** (`741b566`) | Documented intentional 4-tier settings architecture split (identity vs coords vs pricing vs db state) in `docs/SETTINGS-ARCHITECTURE.md` to avoid leaking server fees to client bundles while keeping exports stable. |
| **A5** | Menu seed | **DONE** (`54795a0`) | Created `supabase/seed.sql` with generic brand-neutral categories and menu items matching `supabase/config.toml` (`sql_paths = ["./seed.sql"]`). Added seed instructions to `docs/clone-config.sql` and `docs/DEPLOY-CHECKLIST.md`. |
| **A6** | Broader TEMPLATE-DRIFT gate | **DONE** (`dfac9b5`) | Created `src/tests/unit/template-drift.test.ts` scanning `src/`, `electron/`, `config/` for forbidden literals (`919876543210`, `98765 43210`, `Gaya`, `go4bite`). Fixed residual placeholder in `RiderManagementClient.tsx`. Verified test fails when literal is injected and passes when clean. |
| **A7** | Rename verification script | **DONE** (`3f99b42`) | Created `scripts/verify-clone-names.mjs` inspecting `package.json` (`name`, `build.appId`, `build.productName`) and `android/app/src/main/res/values/strings.xml` (`app_name`). Wired as `npm run verify:clone`. |
| **A8** | License doc ambiguity | **DONE** (`54795a0`) | Clarified in `docs/clone-config.sql` and `docs/DEPLOY-CHECKLIST.md` that `src/lib/license.ts` queries the CENTRAL license database (`NEXT_PUBLIC_LICENSE_URL`); clone DB row is for local reference. |

---

## PART B — Item 2: Order Quota / Plans / Credit (COMPLETED)

**Status: 100% COMPLETE, VERIFIED & PUSHED** — plan executed task-by-task (TDD: each test watched RED → GREEN), commits `efc619d` → `f09799e` on `fix/known-bugs-round-2`.

**Plan (authoritative):** `docs/plans/2026-09-27-order-quota-plans.md` — 7 tasks, TDD, exact code + tests + per-task commits:

- [x] **Task 1: License plan fields** (`efc619d`) — `src/lib/license.ts` `select=*` + `LicenseRow` + `getLicensePlanInfo()`; `docs/central-license-plan-fields.sql`; `docs/DEPLOY-CHECKLIST.md` Plan/Quota section. Tests: 14/14 in `license.test.ts` (9 old unchanged + 5 new).
- [x] **Task 2: Plan catalog + billing math** (`846ec0d`) — `src/lib/plans.ts` (starter ₹999/250, growth ₹2999/1000, pro ₹6999/unlimited, `computeOverage` ₹2.50/order, IST billing helpers) + `plans.test.ts` 12/12.
- [x] **Task 3: getMonthlyUsage() server action** (`3f36404`) — `src/app/actions/usageActions.ts` derives count from `orders` (IST month, UTC+5:30), advisory only + `usageActions.test.ts` 8/8.
- [x] **Task 4: Dashboard banner** (`bf4db6d`) — `src/components/owner/PlanUsageBanner.tsx` (renders null on failure) wired into `OwnerDashboardClient.tsx`; `usageActions` mock added to `OwnerDashboardClient` / `OwnerDashboard.timer` / `MergeAlertDashboard` tests — all green unchanged. `PlanUsageBanner.test.tsx` 6/6.
- [x] **Task 5: /admin/plan page** (`f8a44f6`) — `PlanUsagePanel` (plan card, manual UPI statement, renewal notice, Pro fair-use) + `src/app/admin/plan/page.tsx` + "My Plan" nav in `src/app/admin/layout.tsx`. `PlanUsagePanel.test.tsx` 8/8; `AdminLayout.test.tsx` fixed (lucide mock needed `CreditCard`) → 10/10 combined.
- [x] **Task 6: Never-block source guard** (`67ae3f9`) — `src/tests/unit/actions/quota-no-gate.test.ts` (3/3 pass; **verified it FAILS when a quota reference is injected into `orderActions.ts`, restored clean**); `todo.md` quota sections checked off with per-item status notes.
- [x] **Task 7: Full verification & push** (`f09799e`) — `npm run lint` 0 errors / 23 warnings (exact baseline after dropping one unused import), `npm run test` **1282 passed / 12 skipped / 0 failed** (baseline 1231 → +51 new), `npm run build` passes (`/admin/plan` route emitted). Pushed `3d5984b..f09799e` → `origin`.

**Locked decisions:** derive from `orders` (never a separate counter); legacy license = unlimited; UI failure = render nothing (never gate); manual UPI only; no Razorpay SaaS code; copy rules — owner sees "₹155 overage (₹387.50)", customer-facing billing block is informational only. **All held.**

---

## VERIFICATION CRITERIA

### Part A (item 3) — Status: ALL PASSED ✅

- [x] `rg "919876543210|98765 43210" src/` → **0 hits** in `src/components`, `src/app`, `src/lib`, `config/`.
- [x] `rg "Gaya" src/` → **0 hits**.
- [x] New drift-gate test exists and passes (`src/tests/unit/template-drift.test.ts`); manually verified it FAILS when a forbidden literal is temporarily added.
- [x] Unit test proves `reconcile-payments` and `recover-refunds` return `200 {skipped}` without Razorpay keys (and still work with keys mocked).
- [x] `supabase/seed.sql` exists, referenced by `supabase/config.toml`, contains no brand-specific strings; fresh-clone doc step added.
- [x] Settings consolidation documented in `docs/SETTINGS-ARCHITECTURE.md`.
- [x] `npm run lint` → 0 errors (23 warnings baseline).
- [x] `npm run test` → all pass.

### Part B (item 2) — plan Task 7 + repo hygiene: ALL PASSED ✅ (verified 2026-09-28)

- [x] `npm run lint` → 0 errors (23 warnings max, no new) — **actual output: `✖ 23 problems (0 errors, 23 warnings)` = exact baseline.**
- [x] `npm run test` → all pass incl. new: `license.test.ts` (14), `plans.test.ts` (12), `usageActions.test.ts` (8), `PlanUsageBanner.test.tsx` (6), `PlanUsagePanel.test.tsx` (8), `quota-no-gate.test.ts` (3); 3 dashboard test files still green with the usageActions mock — **actual output: `Test Files 106 passed | 2 skipped (108)` / `Tests 1282 passed | 12 skipped (1294)` (baseline 1231 → +51 new, 0 failed; the 2 skipped files / 12 skipped tests are pre-existing, e.g. BUG-021).**
- [x] `npm run build` → passes — **actual output: build succeeded, `○ /admin/plan` present in route table.**
- [x] `quota-no-gate.test.ts` asserts `orderActions.ts` + `CheckoutForm.tsx` contain no quota references (the never-block invariant) — **3/3 pass on clean tree; injection check: appended `getMonthlyUsage` probe to `orderActions.ts` → test FAILED (1 failed), file restored, `git diff` clean → guard is live.**
- [x] `docs/central-license-plan-fields.sql` written; `docs/DEPLOY-CHECKLIST.md` updated — **Plan/Quota section appended.**
- [x] `todo.md` §4 (lines 71-137) tasks checked off with note + status — **every quota task `[x]` with per-item implementation note; plan-change item left `[ ]` as instructed (manual op — DEPLOY-CHECKLIST); header status line added.**
- [x] `git status` clean; all work committed on `fix/known-bugs-round-2` and pushed to `origin` — **7 commits `efc619d…f09799e` pushed (`3d5984b..f09799e`); working tree clean except environment-managed `.opencode/goals/state.json.lock` (goal-plugin sentinel, bundled with this docs commit).**

### Global invariants (never violate)

- **NEVER block orders at quota** — no edits to `src/app/actions/orderActions.ts` or `src/components/checkout/CheckoutForm.tsx` for quota reasons.
- No restaurant-specific values in code/migrations/tests (env-driven or `docs/clone-config.sql`).
- Server actions return `{ success, data?, error? }`; try/catch every async op; no `any`.
- `.planning/` = read-only; `src/lib/razorpay.ts` + auth code = changes need approval.
- Claim "done" only with the above commands' actual output as proof.

### Out of scope

- Item 1: settlement handshake / admin-approval flow (parked by decision).
- Mid-session feature additions (rider work, manual-UPI receipts, Razorpay subscriptions).
