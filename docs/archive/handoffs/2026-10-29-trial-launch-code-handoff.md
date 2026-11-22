# Handoff — trial-launch code items (2026-10-29) — HISTORICAL

> **Pre-SaaS snapshot.** References to `NEXT_PUBLIC_RESTO_ID` and clone
> deployment describe the old model. See `AGENTS.md` for current tenant rules.

## What to do next

1. **Fix the flaky test** (see “Where I’m stuck” below).
2. **Run final verification, in this order:**
   ```powershell
   npm run lint
   npm run verify:static
   npx vitest run --reporter=dot --maxWorkers=4
   npm run build
   npm run verify:build-secrets
   ```
   `npm run verify:build-secrets` needs `.next/static`, so run it after the build.
3. **Commit in logical batches.** The tree is dirty; nothing from this batch is committed.
   Suggested commits:
   - `feat(redirect): add go4bite.com slug redirect app` — `redirect-app/`, `scripts/lib/clone-lib.mjs` SKIP, `src/tests/unit/redirect/`.
   - `feat(clone): force COD on for trial clones + reset-password script` — `scripts/lib/clone-lib.mjs`, `src/tests/unit/scripts/clone-lib.test.mjs`, `scripts/reset-password.mjs`, `package.json`.
   - `feat(onboarding): require Maps keys and coordinates` — `src/types/onboarding.ts`, `src/components/setup/OnboardingForm.tsx`, onboarding tests.
   - `feat(printer): configurable characters per line` — `electron/printer/*`, `src/components/admin/PrinterSettingsPanel.tsx`, printer tests.
   - `feat(settings): edit restaurant location + health banner` — `src/lib/restoLocation.ts`, `restaurantProfileActions.ts`, `LocationSettingsForm.tsx`, `MapPinPicker.tsx`, checkout split, `HealthBanner.tsx`, tests.
   - `feat(checkout): browsable locked menu, online-pay notice, legal pages, webhook 503` — `HomeClient.tsx`, `LicenseLock.tsx`, `CheckoutForm.tsx`, `PaymentsSettingsForm.tsx`, `terms/`, `privacy/`, webhook route + test.
   - `fix(rider): mark offline on logout; scan build artifacts for secrets` — `riderActions.server.ts`, rider tests, `scripts/scan-build-secrets.mjs`, `.github/workflows/ci.yml`, `docs/DEPLOY-CHECKLIST.md`.
4. **Update `todo.md`** checkboxes for T-1 (code only), T-2, T-4, T-5, T-6, T-7, T-8, T-12, P-1, P-3, P-4, P-6, VC-1.3, VC-OPEN-2. Mark P6/P8 verified as already fixed; P21 remains deferred by owner decision.
5. Do not push or tag until the user says so.

## Where I’m stuck

**Flaky test:** `src/app/rider/dashboard/page.test.tsx:292`.

Test: “mount with nothing saved stays offline without a DB write; resume sync writes false (kills stale-true) (F13)”.

- It failed once when the file was run after a batch of other tests: `setRiderOnline` was never called after `visibilitychange`, so `waitFor` timed out at line 292.
- It passed when run alone with `-t`, and passed on a full-file rerun.
- Not root-caused. Likely timing/order: the `visibilitychange` listener attaches only after `rider` hydrates, and the test dispatches immediately after `findByTestId('terminal-view')`; `localStorage.clear()` in `beforeEach` may also race with the previous test’s async writes.
- Suggested investigation: run the file 5–10 times in a loop, check listener attach vs. rider hydration, and whether `document.visibilityState` spy is installed before the listener fires. Do not “fix” by adding arbitrary sleeps.

**Not verified yet:** lint (one error was fixed after the last run), static gates, full suite, production build, build-secret scan.

## Context you need

### State
- Branch: current worktree of `E:\desktop\go4bite\go4bite-code`.
- Last commit: `846a13c`; tag `v0.1.0` already exists from the previous batch.
- Working tree: 35 modified files + 12 untracked paths (run `git status --short`). All changes described below are uncommitted.

### What is implemented
- **T-1** — standalone `redirect-app/` Next app. Resolver in `redirect-app/lib/resolveRedirect.ts`, route in `redirect-app/app/[[...slug]]/route.ts`. 302 + `Cache-Control: no-store`, reserved slugs, subpath/query preserved, default `https://<slug>.go4bite.com`, optional `RESTO_DEPLOYMENTS` JSON map. 33 unit tests. Vercel/DNS/wildcard cert still user-only.
- **T-2** — `scripts/lib/clone-lib.mjs` writes `NEXT_PUBLIC_ENABLE_COD=true` by default; `enableCod: false` opts out.
- **T-4** — `scripts/reset-password.mjs` + `npm run reset-password -- <slug>`. Uses `NEXT_PUBLIC_RESTO_ID`, `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SECRET_KEY`/`SUPABASE_SERVICE_ROLE_KEY`; upserts `owner_credentials.id='owner'`. Never prints secrets.
- **T-5** — `src/components/admin/HealthBanner.tsx`, rendered in `src/app/admin/layout.tsx`; polls `/api/health` every 5 minutes.
- **T-6** — `validateOnboardingInput` now rejects `lat=0,lng=0`, missing `mapsKey`, missing `browserMapsKey`; onboarding form makes Maps keys required.
- **T-7** — printer `charsPerLine` (32/35/42/48, default 48) through `electron/printer/printReceipt.js`, `format.js`, `bill.js`, `kot.js`, and `PrinterSettingsPanel.tsx`.
- **T-8** — `src/lib/restoLocation.ts` (`getRestoCoordinatesFromDb`, DB → env fallback); `saveRestaurantLocation` action; `LocationSettingsForm` in Settings → Information; checkout is now server wrapper `src/app/checkout/page.tsx` + client `CheckoutPageClient.tsx`; `CheckoutForm` accepts `restoCoords`; order quote/create and distance actions read DB coords. `MapPinPicker` has a light theme.
- **T-12** — `src/app/terms/page.tsx`, `src/app/privacy/page.tsx`; links in checkout footer.
- **P-1** — `HomeClient` no longer replaces the page with `LicenseLock`; shows a banner and keeps the menu browsable. Checkout still shows the full lock.
- **P-3** — checkout shows an amber “Online payment is disabled” notice; admin shows “Online pay is disabled” when no keys.
- **P-4** — Razorpay webhook returns `503` with a clear config reason for missing secret or tenant/credential failure.
- **P-6** — rider APK/FCM instructions added to `docs/DEPLOY-CHECKLIST.md`; browser `/rider/login` documented as the default.
- **VC-1.3** — `scripts/scan-build-secrets.mjs` + `npm run verify:build-secrets`; CI runs it after `npm run build`.
- **VC-OPEN-2** — `logoutRider` now sets `is_online: false` in the same server-side update that bumps `token_version`, so a failed client-side offline write cannot leave the rider online.
- **P21/P8/P6** — verified: P8 already scopes push tokens to the session rider; P6 `quoteOrder` already has a license gate + 10/min per-IP limit; P21 remains intentionally deferred (owner decision documented in `src/lib/rateLimit.ts`).

### Tests already passing
- T-1..T-7 batch: 11 files / 109 tests.
- T-8: 5 files / 55 tests; order/distance: 3 files / 117 tests; `LocationSettingsForm`: 2 tests.
- P-3/P-4/rider batch: 5 files / 173 tests.
- `npx tsc -p redirect-app/tsconfig.json --noEmit` passed.
- Rider dashboard test passed alone and on rerun; the single failure is the flake above.

### Constraints
- Do not probe a live deployment. Localhost + throwaway Supabase + Razorpay **test** keys only.
- TypeScript strict, no `any`; server actions return `{ success, data?, error? }`.
- Do not delete files without explicit confirmation.
- `.gitignore` ignores most `*.json` by basename exceptions; `redirect-app/package.json` and `tsconfig.json` are already unignored.
- Full suite is slow (~5.5 min); use `npx vitest run --reporter=dot --maxWorkers=4`.

### Still user-only (do not attempt)
- T-1 Vercel project, DNS at Hostinger, wildcard `*.go4bite.com` cert, per-clone subdomains.
- T-3 alert-channel decision; push/email provider keys.
- T-5 Vercel `CRON_SECRET`; T-11 Maps quotas/budget.
- T-4 running the reset against a real DB.
- P-4 Razorpay dashboard webhook URL/secret.
- P-5 WhatsApp/SMS provider + DLT; P-6 `google-services.json` + FCM envs.
- T-7 real printer hardware test; T-8 real coordinates confirmation.
- T-12 legal approval; R-4/R-5/R-6/R-8/P-2 business-policy decisions.
- VC-1.1 key rotation + git-history purge; VC-OPEN-1 live migration; VC-4.5 test-Supabase probe.
