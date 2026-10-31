# Razorpay Payment Settings (Owner-Pasted Keys) — Finish & Verify Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Land the already-written "owner pastes their own Razorpay keys in Admin → Settings → Payments" feature: close verification gaps, apply the migration, update docs, and commit in reviewable slices.

**Architecture:** New `restaurant_payment_settings` table (RLS on, zero policies → service-role only) stores key id/secret/webhook secret per deployment tenant. `resolveRazorpayCredentials()` prefers DB rows over env vars (60s cache), so every consumer — checkout modal, webhook verify, refunds, cron — transparently uses dashboard keys. A new public, rate-limited `getPublicPaymentConfig()` tells checkout whether online pay is available and which public key to open the modal with.

**Tech Stack:** Next.js 16 Server Actions · Supabase Postgres (RLS) · React 19 · Vitest 4 · Playwright 1.59 · Razorpay Node SDK 2.9.6
**Reference docs:** `docs/RAZORPAY-RESEARCH.md` (Model A chosen, §107–109), `docs/SETTINGS-ARCHITECTURE.md`

> **Code-writing note (user instruction: "NO CODE" for this planning pass):** no implementation code is reproduced here. Every task names exact files/lines, exact strings, and exact verification commands. Code appears only at execution time.

---

## 0. Current State — All Feature Code Is Already Written (uncommitted)

| File | Status | Purpose |
|------|--------|---------|
| `supabase/migrations/20261004010000_restaurant_payment_settings.sql` | NEW | Table + `ENABLE ROW LEVEL SECURITY`, no policies |
| `src/types/database.types.ts` | MOD (+32) | `restaurant_payment_settings` row/insert/update types |
| `src/lib/razorpayCredentials.ts` | MOD (+73) | `loadDbCredentials` (DB wins → env fallback), 60s creds cache, `isRazorpayConfigured()`, cache reset clears both caches |
| `src/lib/razorpay.ts` | MOD (+8) | Client cache keyed `tenant::keyId` (rotation misses cache), `resetRazorpayClientCache()` |
| `src/app/actions/paymentSettingsActions.ts` | NEW (203 lines) | `getPaymentSettings` / `savePaymentSettings` / `clearPaymentSettings` (admin-gated) + public `getPublicPaymentConfig` (rate-limited, env fallback) |
| `src/components/admin/PaymentsSettingsForm.tsx` | NEW (243 lines) | Paste form, masked status, show/hide secret, two-tap clear |
| `src/app/admin/settings/page.tsx` | MOD (+2) | Mounts the form |
| `src/components/CheckoutForm.tsx` | MOD (±32) | `paymentCfg` state hydrated from `getPublicPaymentConfig()`; pay button + modal key driven by it |
| `src/app/api/cron/reconcile-payments/route.ts`, `recover-refunds/route.ts`, `src/app/actions/ownerActions.ts` | MOD | `!process.env.RAZORPAY_KEY_ID` guards now fall back to `isRazorpayConfigured()` |
| `src/app/api/webhook/razorpay/route.ts` | untouched | Already resolves secret via `resolveRazorpayCredentials` (line 24–26) → DB webhook secret flows automatically |
| `.env.example` | MOD | Razorpay env vars re-labelled OPTIONAL fallback |
| `src/tests/unit/lib/razorpayCredentials.test.ts` | MOD (+128) | DB-wins, fallback, cache, `isRazorpayConfigured` suites |
| `src/tests/unit/actions/paymentSettingsActions.test.ts` | NEW (210 lines) | Auth gate, validation, masking, upsert, public config |
| `src/tests/e2e/*.spec.ts` (4 files) | MOD | **Unrelated** T-021 flake fixes (timeouts, serial mode, price-confirm) — see Task 8 |
| `scripts/clone.mjs` | MOD | **Unrelated / undecided** — see Task 7 |

## 1. Settled Design Decisions (do NOT re-open)

1. **Business model:** Model A — each restaurant owns its Razorpay account; we never touch funds (`docs/RAZORPAY-RESEARCH.md:107`). The other evaluated models (B partner-split, C platform-collect) were rejected for licensing/complexity.
2. **Storage model:** owner-pasted keys live in Postgres keyed by `restaurants.id`; **DB wins, env is fallback**; env-only clones behave exactly as before.
3. **Security:** RLS enabled with zero policies (service-role only); key id masked (`first10****last4`); key secret never leaves the server; public endpoint exposes only the public key id and is rate-limited (30/min/IP).
4. **Degrade-to-COD:** any failure in `getPublicPaymentConfig` falls back to env, and to `enabled:false` when no env key — never a broken checkout.
5. **UX:** save writes the full row (no partial updates — re-paste key pair when rotating); clear is two-tap and falls back to env.
6. **Caching:** creds cached 60s; save/clear resets both tenant/creds cache and Razorpay client cache → rotation takes effect immediately.

## 2. Verification Gaps (evidence — measured this session)

| # | Gap | Evidence |
|---|-----|----------|
| G1 | **1 new lint warning** introduced by this feature | `npm run lint` → `PaymentsSettingsForm.tsx:57` unused `eslint-disable` directive (0 errors, 6 warnings; the other 5 are pre-existing in unrelated test files) |
| G2 | **Full unit suite not run** — only the 2 touched files pass | `npx vitest run` on the 2 files → 37/37 pass; `npm run test` (whole suite) never run with these changes |
| G3 | **`npm run build` not run** | No build performed since changes |
| G4 | **Migration never applied** to any database | File exists; `npx supabase db push` not run. Until applied, `savePaymentSettings` surfaces the raw Postgres error `relation "public.restaurant_payment_settings" does not exist` (no friendly hint, unlike `onboardingActions.ts:55` / `authActions.ts:169`) |
| G5 | **E2E smoke not run** after `CheckoutForm` changed | `npm run test:e2e:smoke` (6 specs) never run on this tree |
| G6 | **RLS never verified live** | Table claims service-role-only; no anon-key read test executed |
| G7 | **Manual owner journey never walked** | Save → checkout → webhook → clear → cron, end-to-end |
| G8 | **Docs still say "set Razorpay env vars"** | `docs/DEPLOY-CHECKLIST.md:15` |
| G9 | **Two out-of-scope diffs riding along** | `scripts/clone.mjs` (execFileSync→execSync) and 4 E2E specs (T-021 flake fixes) |

## 3. Known Limitations (accepted at design time — no action)

- Rate-limited public config on a **dashboard-keys-only** clone (no env) returns `enabled:false` until the limit window resets → COD offered. Rare, self-healing, accepted.
- Rotating keys while a visitor holds a stale `paymentCfg` — modal opens with old key, payment fails, user retries. Accepted.
- Webhook secret is optional; when absent, falls back to `RAZORPAY_WEBHOOK_SECRET` env, else webhook returns 500 "not configured" (pre-existing behavior).

---

## Task 1: Fix the new lint warning

**Files:**
- Modify: `src/components/admin/PaymentsSettingsForm.tsx:57`

- [ ] **Step 1: Remove the unused directive.** Delete line 57 (`// eslint-disable-next-line react-hooks/exhaustive-deps`). The `useEffect` at lines 42–58 intentionally has `[]` deps and the rule reports no problem, so the suppression is dead.
- [ ] **Step 2: Re-run lint and confirm the warning is gone.**

Run: `npm run lint`
Expected: 0 errors, 5 warnings — **none** in `PaymentsSettingsForm.tsx` (the remaining 5 are pre-existing in unrelated test files and are out of scope).

---

## Task 2: Actionable error when the migration hasn't been applied

Consistent with the onboarding work (`onboardingActions.ts:55`, `authActions.ts:169`): a clone that hasn't run `db push` must get an instruction, not a raw Postgres error.

**Files:**
- Modify: `src/app/actions/paymentSettingsActions.ts` (error branches at ~line 50–53 `getPaymentSettings`, ~line 124–127 `savePaymentSettings`, ~line 157–160 `clearPaymentSettings`)
- Test: `src/tests/unit/actions/paymentSettingsActions.test.ts`

- [ ] **Step 1: Add a failing test** in `paymentSettingsActions.test.ts` under a new `describe('migration not applied')`:
  - Mock `db.from(...).upsert` (and separately `.select`) to return `error: { message: 'relation "public.restaurant_payment_settings" does not exist' }`.
  - Assert `savePaymentSettings({ keyId: 'rzp_test_abc123456', keySecret: 'supersecret99' })` returns `success: false` and `error` matching `/supabase db push/`.
- [ ] **Step 2: Run it, watch it fail.**

Run: `npx vitest run src/tests/unit/actions/paymentSettingsActions.test.ts`
Expected: FAIL (message does not mention `supabase db push`).

- [ ] **Step 3: Implement.** In each of the three error branches, when `error.message` contains `restaurant_payment_settings` **and** (`does not exist` or `42P01`), replace the returned error with exactly:
  `Payment settings table missing — run \`npx supabase db push\` on this clone, then retry.`
  (Same pattern/string family as `onboardingActions.ts:55`.)
- [ ] **Step 4: Re-run the file.**

Run: `npx vitest run src/tests/unit/actions/paymentSettingsActions.test.ts`
Expected: PASS — all prior tests still green (now 38+).

---

## Task 3: Tier-3 verification (lint + full unit + build)

- [ ] **Step 1:** Run `npm run lint`
Expected: 0 errors; 5 pre-existing warnings only (no `src/components/admin/PaymentsSettingsForm.tsx` entry).
- [ ] **Step 2:** Run `npm run test`
Expected: all suites pass. Watch specifically: `razorpayCredentials.test.ts`, `paymentSettingsActions.test.ts`, `razorpay.test.ts`, `webhook/razorpay/route.test.ts`, `money-failure-repros.test.ts`, `failure-path-sweep.test.ts`, `env-audit.test.ts` (these touch the changed modules).
- [ ] **Step 3:** Run `npm run build`
Expected: production build succeeds (proves `CheckoutForm` + server-action wiring compiles under strict TS).
- [ ] **Step 4:** If any failure → fix → re-run the failing command only, then re-run the full three. Do not proceed on red.

---

## Task 4: Apply the migration + verify RLS — ✅ APPROVED by user ("do all whatever needed to make changes live")

**Files:**
- `supabase/migrations/20261004010000_restaurant_payment_settings.sql` (already written, additive only, non-destructive)

- [ ] **Step 1:** Run `npx supabase db push`
Expected: migration applied cleanly on the target project (baseline + deltas). If the connection balks, see `supabase/CONNECTION-ISSUE.md`.
- [ ] **Step 2: Verify RLS lockdown** — in the Supabase SQL editor (or `psql`), as **anon** key:
  - `select * from public.restaurant_payment_settings;` → expects **0 rows or permission denied**, never data.
  - Confirm `\d restaurant_payment_settings` shows `RLS: enabled` and no policies exist.
- [ ] **Step 3: Smoke the degraded path pre/post** — with table present but empty and env keys unset, `getPaymentSettings()` must return `source: 'none'` (not an error).

---

## Task 5: E2E smoke (checkout path changed)

- [ ] **Step 1:** Run `npm run test:e2e:smoke`
Expected: 6 specs green (cart-persistence, cod-happy-path, cod-cancel-window, checkout-blocked-order, owner-rider-smoke, razorpay-csp). `CheckoutForm` now issues a `getPublicPaymentConfig()` round-trip on mount — the specs exercise that path.
- [ ] **Step 2:** If a single spec flakes, re-run it alone with `--workers=1` before touching any code (per AGENTS.md flake policy).

---

## Task 6: Manual QA checklist (owner journey)

- [ ] **1. Save:** `/admin/settings` → paste `rzp_test_…` id + secret → Save → toast + status shows `Active key: rzp_test_ab****wxyz / saved in this dashboard`.
- [ ] **2. Masking:** reload page → secret field empty, only masked id shown; browser network tab shows no secret in any response payload.
- [ ] **3. Checkout uses DB key:** open `/checkout`, devtools console → the payment modal key matches the saved key id (not env).
- [ ] **4. Pay ₹1 test** (test-mode UPI/card) → success page → webhook `payment.captured` marks order paid (webhook secret from DB row if saved).
- [ ] **5. Clear:** tap "Remove saved keys" twice → status falls back to `from server environment` (or "No payment keys configured yet" when env is empty) → checkout degrades to COD if nothing configured.
- [ ] **6. Cron fallback:** `GET /api/cron/reconcile-payments` with dashboard keys and **no** env → returns `{"ok":true}` work, not `skipped: 'razorpay-not-configured'`.
- [ ] **7. Unauthenticated:** `curl` the server actions without admin session → `Unauthorized`, zero DB access.

---

## Task 7: Decide the `scripts/clone.mjs` change — ✅ DECIDED: Option A (revert)

Recorded: user approved "do all whatever needed" → take the recommended revert. The execFileSync→execSync swap is out of scope for this feature.

- [ ] **Step 1:** `git checkout -- scripts/clone.mjs` (restore `execFileSync(npm.cmd, ['install'])`).
- [ ] **Step 2:** Only if a later session proves `npm run clone` is broken on this machine without the change, re-land it as its own commit with its own verification — never inside the payment-settings slices.

## Task 8: Split the unrelated E2E flake fixes (T-021) into their own commit

The 4 modified specs (`cod-happy-path`, `failure-path-sweep`, `batch-posthoc-merge`, `razorpay-csp`) contain the 2026-10-03 flake work (timeout bumps, `serial` mode, price-confirm handling) — unrelated to payment settings.

- [ ] **Step 1:** Commit them first, separately:
  `git add src/tests/e2e/ && git commit -m "test(e2e): apply T-021 flake fixes — serial sweep, timeout margins, price-confirm"`
- [ ] **Step 2:** Then commit the feature in slices (Task 9).

## Task 9: Commit the feature in reviewable slices

Order (each green after Task 3):

- [ ] **Slice 1 — schema:** `supabase/migrations/20261004010000_restaurant_payment_settings.sql` + `src/types/database.types.ts` → `feat(db): restaurant_payment_settings table (RLS, service-role only)`
- [ ] **Slice 2 — resolution layer:** `src/lib/razorpayCredentials.ts` + `src/lib/razorpay.ts` + their unit test → `feat(payments): DB-stored Razorpay credentials win over env; tenant-keyed client cache`
- [ ] **Slice 3 — settings UI:** `src/app/actions/paymentSettingsActions.ts` + `PaymentsSettingsForm.tsx` + `src/app/admin/settings/page.tsx` + its unit test → `feat(admin): owner-pasted Razorpay keys in Settings → Payments`
- [ ] **Slice 4 — consumers:** `CheckoutForm.tsx` + 2 cron routes + `ownerActions.ts` + `.env.example` → `feat(payments): checkout/cron consume dashboard credentials with env fallback`
- [ ] **Re-run** `npm run lint && npm run test && npm run build` after the last slice (tier 3).

## Task 10: Docs

- [ ] **Step 1:** `docs/DEPLOY-CHECKLIST.md:15` — reword step 5 from "set Razorpay env vars" to: create Razorpay account → **paste keys in Admin → Settings → Payments (or set env vars as fallback)** → ₹1 test transaction. Keep line 47 as-is.
- [ ] **Step 2:** `docs/DEPLOY-CHECKLIST.md` schema step (line 5) already says `npx supabase db push` — confirm it lists this migration implicitly (it does, via "all deltas"); no edit needed.
- [ ] **Step 3 (optional, low):** `.kiro/steering/architecture.md:47` — note DB-first credentials. Not blocking.

## Task 11: Real-world live-DB tests (user-requested — "see the system work in real")

New file following the exact conventions of `src/tests/integration/rls/anon.test.ts` + `db_integration.test.ts`: `describe.skipIf(!isDBConfigured)` env gate, anon + service-role clients from `@supabase/supabase-js`, TAG-prefixed state with **snapshot/restore in `beforeAll`/`afterAll`** (this table may hold the deployment's real keys — final state must equal initial state, always).

**Files:**
- Create: `src/tests/integration/payments/payment-settings-live.test.ts`

**Command:** `npx vitest run --config vitest.integration.config.ts src/tests/integration/payments/payment-settings-live.test.ts`
**Dependency:** Task 4 (`db push`) must be done first — otherwise the file's gate should be extended to also skip when the table is missing.

- [ ] **Step 1: Write the suite** with these test cases against the REAL database:

  1. **snapshot/restore harness** — `beforeAll`: create service-role + anon clients; read the current `restaurant_payment_settings` row for the deployment tenant (`select id from restaurants limit 1` → tenant id, or the row behind `getDeploymentTenantId()`), stash it (`null` if absent). `afterAll`: restore exactly — re-insert the stashed row or delete the test row; call `resetRazorpayTenantCache()` so no fake creds linger in process memory.
  2. **service-role round-trip:** upsert a fake test row (`rzp_test_liveintegration`-style id, `secret` value `integration_secret_123456`, webhook `wh_integration`), read it back — values match.
  3. **`resolveRazorpayCredentials` (real path):** after `resetRazorpayTenantCache()`, resolves to the DB row's key id/secret and `webhook_secret` — proving the payment path reads the live table (no mocks).
  4. **DB-wins-over-env:** set `process.env.RAZORPAY_KEY_ID` to a different fake value → resolver still returns the DB key id.
  5. **anon read denial (automates gate B3):** anon client `select` on the table → `error !== null || rows.length === 0` (per the RLS-deny semantics documented in `rls/anon.test.ts:14-17`).
  6. **anon write denial:** anon client `insert` → error truthy (4xx).
  7. **`getPaymentSettings` masking (real action, mocked auth only):** mock `verifyAdminSession` → success (same trick as `db_integration.test.ts:6-18`), real supabase → response `keyIdMasked` contains `****` and never equals the raw id; `JSON.stringify(res)` does not contain the secret.
  8. **`save → clear` lifecycle:** save fake keys via the real action → row exists → clear → row gone (then restore original state in `afterAll`).
  9. **`isRazorpayConfigured()`** returns `true` while the DB row exists, `false` after clearing (when env also absent) — the cron gate, proven live.

- [ ] **Step 2: Optional live-Razorpay API check** (same file, separate `describe.skipIf`): when `RAZORPAY_KEY_ID` exists **and** starts with `rzp_test_`, create a ₹1 order via the real SDK (`orders.create({amount: 100, currency: 'INR', receipt: 'live_test_'+Date.now()})`), `orders.fetch` it back, assert status — then no cleanup needed (test-mode order, harmless). Skips silently on live keys or no keys.

- [ ] **Step 3: Run it.**

Run: `npx vitest run --config vitest.integration.config.ts src/tests/integration/payments/payment-settings-live.test.ts`
Expected: all tests pass (or `skipped` when `isDBConfigured` is false — that counts as NOT met for verification gate A7; run against a configured DB).

- [ ] **Step 4: Prove restoration.** Re-run the same command a second time — must still pass (idempotent; first run's cleanup left no residue). Also `select * from restaurant_payment_settings` shows the original row (or none), not the test row.

---

## Verification Criteria (Definition of Done)

The feature is DONE only when **every** criterion below is observed passing — claims without output don't count. Criteria are ordered so cheap automated gates run first; anything red blocks the rest.

### A. Automated gates (machine-checkable)

| # | Criterion | Command | Pass condition |
|---|-----------|---------|----------------|
| A1 | Lint clean for this feature | `npm run lint` | Exit 0, **0 errors**; warnings limited to the 5 pre-existing ones (none in `PaymentsSettingsForm.tsx`, `paymentSettingsActions.ts`, `razorpayCredentials.ts`, `razorpay.ts`) |
| A2 | Full unit suite green | `npm run test` | Exit 0; every suite passes, explicitly including: `razorpayCredentials.test.ts`, `paymentSettingsActions.test.ts`, `razorpay.test.ts`, `api/webhook/razorpay/route.test.ts`, `money-failure-repros.test.ts`, `failure-path-sweep.test.ts`, `env-audit.test.ts` |
| A3 | Production build | `npm run build` | Exit 0 — Next.js build completes with no TS/webpack errors |
| A4 | E2E smoke (checkout touched) | `npm run test:e2e:smoke` | All 6 specs pass (cart-persistence, cod-happy-path, cod-cancel-window, checkout-blocked-order, owner-rider-smoke, razorpay-csp); a flake may be retried once with `--workers=1` before being called a failure |
| A5 | New migration-present error path | `npx vitest run src/tests/unit/actions/paymentSettingsActions.test.ts` | Exit 0 with the `describe('migration not applied')` tests present and passing (Task 2 landed) |
| A6 | No secret material in client-visible output | `git grep -nE "keySecret" src/components src/app -- ':!*test*'` | No component or page ever renders/propagates `keySecret`; only `paymentSettingsActions.ts` handles it server-side |
| A7 | **Real-world live-DB suite passes** | `npx vitest run --config vitest.integration.config.ts src/tests/integration/payments/payment-settings-live.test.ts` | Exit 0, all tests executed (**not skipped** — `skipped` means the env gate saw no configured DB = NOT met); run twice, second run also green (proves snapshot/restore) |

### B. Database gates (post `npx supabase db push`)

| # | Criterion | How to check | Pass condition |
|---|-----------|--------------|----------------|
| B1 | Migration applied | `npx supabase db push` | Reports `20261004010000_restaurant_payment_settings.sql` applied (or already in sync) |
| B2 | RLS enabled, zero policies | SQL editor: `select relrowsecurity from pg_class where relname='restaurant_payment_settings';` → `true`; `select count(*) from pg_policies where tablename='restaurant_payment_settings';` → `0` | true + 0 |
| B3 | Anon cannot read | **Automated by Task 11 tests 5–6** (anon read → 0 rows/error, anon write → error); manual equivalent: `select * from public.restaurant_payment_settings;` with the **anon** key | Returns 0 rows or permission denied — never any data |
| B4 | Empty-row degrade | `getPaymentSettings()` against empty table, env unset | Returns `{success:true, source:'none', keyIdMasked:null}` — not an error |

### C. Manual owner-journey gates (Task 6 checklist is the source)

| # | Criterion | Pass condition |
|---|-----------|----------------|
| C1 | Save + mask | Save `rzp_test_…` pair → status shows masked id `rzp_test_ab****wxyz` + "saved in this dashboard"; reload → secret field empty; no response payload contains the secret |
| C2 | Checkout uses DB key | `/checkout` modal opens with the saved key id (devtools), env can be absent |
| C3 | ₹1 test payment succeeds | Test-mode payment completes → order `payment_status='paid'` (webhook verified with DB webhook secret when saved) |
| C4 | Clear falls back | Two-tap clear → status reverts to "from server environment" / "No payment keys configured yet"; checkout degrades to COD when nothing configured (no crash, no broken button) |
| C5 | Cron fallback | `GET /api/cron/reconcile-payments` with dashboard keys + no env → runs (no `skipped:'razorpay-not-configured'`) |
| C6 | Auth gate | Server action call without admin session → `Unauthorized`, zero DB reads |

### D. Delivery gates

| # | Criterion | Pass condition |
|---|-----------|----------------|
| D1 | Out-of-scope diffs split | 4 E2E flake-fix specs committed as their own T-021 commit; `scripts/clone.mjs` either reverted or justified+verified per Task 7 (user decision recorded) |
| D2 | Feature commits sliced | All 5 slices from Task 9 exist, each green |
| D3 | Docs updated | `docs/DEPLOY-CHECKLIST.md:15` mentions dashboard paste as the primary path (env as fallback) |
| D4 | Tier-3 re-run after last slice | `npm run lint && npm run test && npm run build` all pass on the final committed tree |

**Rule for the /goal session:** a criterion with no captured command output = NOT met. If A1–A4 fail, fix before touching B/C. B4 and C6 are the security/degrade spot-checks — never skip them.

---

## Execution Handoff

**Plan saved to `docs/plans/2026-10-04-payment-settings-PLAN.md`.** Plan-only pass — no feature code written; only this plan file was touched.

**Approvals recorded (user, 2026-10-04):**
- ✅ Task 4 — "do all whatever needed to make changes live": `npx supabase db push` against the project is approved.
- ✅ Task 7 — Option A: revert `scripts/clone.mjs`.
- ✅ Task 11 — real-world live-DB tests requested explicitly.

**Build this in the /goal session.** Suggested order: Task 7 (revert) → Task 1 (lint) → Task 2 (migration-error tests) → Task 3 (tier-3 gates) → Task 4 (`db push`) → **Task 11 (live-DB suite)** → Task 5 (e2e smoke) → Task 6 (manual QA) → Task 8 (T-021 split) → Task 9 (slices) → Task 10 (docs) → final **Verification Criteria A1–A7, B1–B4, C1–C6, D1–D4**.

Execution options:

1. **Subagent-Driven (recommended)** — fresh subagent per task, review between tasks.
2. **Inline Execution** — run tasks in this session with checkpoints.

**Definition of done = the Verification Criteria section above, with captured command output for every gate.**
