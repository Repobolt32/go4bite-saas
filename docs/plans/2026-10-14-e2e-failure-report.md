# E2E Failure Report — 2026-10-14 (after the DRIVING→DRIVE fix)

Purpose: hand-off document. Everything below is evidence-based; anything unproven is
marked **UNVERIFIED**. Fix in a next session — nothing here was fixed beyond the items
in "Changes applied this session".

## Changes applied this session

Now packaged on branch `fix/routes-travel-mode-drive` (created from HEAD `2fcfd9a`; the
master checkout was reverted, so master still contains the `DRIVING` bug). Commits:

- `022a48f` fix: Google Routes travelMode must be DRIVE - 'DRIVING' returns HTTP 400
- `a75c43f` test: A4b assertions expect travelMode DRIVE (carries the previously-uncommitted A4b block)
- `4b69332` chore: ignore .next-e2e/** and .next-trip/** in eslint

Use: `git switch fix/routes-travel-mode-drive` — merge: `git merge fix/routes-travel-mode-drive`
(run from master). Nothing was pushed. The `test.only` removal (item 1 below) is not in
git — it stays in the untracked spec file in the working tree.

1. `tests/cod-revenue-cost-vc.spec.ts:171` — removed a leftover `test.only` that was
   silently truncating every full-suite run to a single test.
2. `src/app/actions/distanceActions.ts` — `travelMode: 'DRIVING'` → `travelMode: 'DRIVE'`
   at lines 125, 191, 232. **This is the critical production bug fix.**
   - Google Routes API v2 rejects `"DRIVING"` with HTTP 400
     (`Invalid value at 'travel_mode' (...RouteTravelMode), "DRIVING"`), proven by live
     probe with the repo's own `GOOGLE_MAPS_API_KEY` against
     `POST https://routes.googleapis.com/directions/v2:computeRoutes`.
     `"DRIVE"` returns 200 with a route. `"TWO_WHEELER"` (the pre-`76553ae` value) is
     also valid.
   - Introduced by commit `76553ae` ("perf: remaining route calls use DRIVING — Essentials
     SKU, 3x cheaper (A4b)"). HEAD `2fcfd9a` includes it.
   - Effect of the bug: every real server route call returned null → `createOrder`
     rejected with "Unable to calculate delivery route" (`orderActions.ts:254-257`, no
     fallback); `combineHeldPair` blocked merges ("Route unavailable — merge blocked",
     `ownerActions.ts:1142-1144`). Masked in tests because E2E orders use near-identical
     coords (proximity override `distanceActions.ts:107-113`, ~22 m) and unit tests
     mocked fetch and asserted the wrong string.
3. `src/tests/unit/actions/distanceActions.test.ts` — the A4b block (lines ~337-392):
   describe/it titles and 3 assertions updated `'DRIVING'` → `'DRIVE'`.
4. `eslint.config.mjs` — added `.next-e2e/**` and `.next-trip/**` to `globalIgnores`
   (full `npm run lint` was scanning those build dirs and hanging >5 min; the existing
   list already had `.next-drill/**` and `.next-keyless/**`).

## Verification of the fix

- Unit: `npx vitest run src/tests/unit/actions/distanceActions.test.ts` → 21/21 pass.
- Lint: `npm run lint` completes; 0 problems in modified files. One pre-existing error
  remains: `tests/rider-trip-sim.spec.ts:68` `'raceId' is never reassigned. Use 'const'`
  (`prefer-const`) — untracked file, not touched by me.
- E2E targeted rerun (command below) → `razorpay-csp` now passes 3/3; the dev-server log
  shows `createOrder SUCCESS: Order created atomically ...` and
  `generateRazorpayOrder ... RP Order ID order_Tnkj1WmZ9C3DxU`. Before the fix this
  failed at `createOrder` with "Unable to calculate delivery route".

Command used:

```powershell
$env:NEXT_DIST_DIR='.next-e2e'   # avoids lock clash with any manually running dev server
npx playwright test --project=e2e-src --project=chromium --no-deps --workers=1 --reporter=list `
  src/tests/e2e/batch-posthoc-merge.spec.ts src/tests/e2e/razorpay-csp.spec.ts tests/cod-revenue-cost-vc.spec.ts
```

Result: **7 passed, 2 failed, 5 did not run (4.6 min)**.
Passed: VC-T1, VC-R1, VC-R2, VC-G1, razorpay-csp x3.

## Failure A — VC-A1 "broadcast accept while holding an order"

- File/test: `tests/cod-revenue-cost-vc.spec.ts:171` (chromium project), fails at line 203.
- Symptom: click `[data-testid="broadcast-accept-btn"]` (line 201) → then
  `expect.poll(rider_id of orderB).toBe(riderId)` times out 30 s → `Received: null`.
  The button click DID reach the server: log shows
  `acceptOrder(token, "8843b58b-...", "19167f90-...") in 2083ms` (200).
  So `acceptOrder` ran and returned a failure — the order was never assigned.
- Why the reason is invisible: `OrderBroadcast.tsx` shows accept errors as **toasts**
  (`push(error,'error')`), but the test only listens to `dialog` events (line 183) and
  asserts on dialogs (line 208). The real reject reason never appears in the report.
- Re-run alone previously: 4 passed, 1 failed → deterministic, not flaky.
- Candidate reject branches inside `acceptOrder` (`src/app/actions/riderActions.server.ts:207-439`),
  all with the exact user-facing error text:
  - L235 `Order already taken or no longer available` (rider_id/rapido race)
  - L252 `Order temporarily unavailable. Try again.` (logs a warn — none appeared in the run log)
  - L256 `Order is stale and can no longer be accepted` (`isOrderStale`, `src/lib/orderStaleness.ts`
    — seeded orders are fresh, unlikely)
  - L279 `Rider is offline` (`riders.is_online === false` — seeded true; suspect the
    dashboard online-sync could flip it, **UNVERIFIED**)
  - L293 `Rider already has 2 active orders. Complete one first.` (`activeCount >= 2`)
  - L308 `Finish your current delivery first — new orders unlock right after` (held order `out_for_delivery`)
  - L331 / L335 / L393 `Order too far to batch with your current order` (estimate-based delay
    gate at L388-394; with all seeds at identical coords 24.7739, 85.0037 this should pass —
    which is suspicious, **UNVERIFIED**)
  - L431 SQL error / L433 FCFS 0-rows (`Order already taken or no longer available`)
- Test fixture facts (`tests/cod-revenue-cost-vc.spec.ts:72-99`): rider inserted with
  `is_active: true, is_online: true`; `orderHold` seeded `preparing`, rider-held;
  `orderTracker` seeded `out_for_delivery` (delivered by VC-R1 earlier in the same file);
  `orderB` seeded fresh `preparing`, unassigned; rogue unassigned orders are cancelled
  first (L185-189). Rider JWT is minted without a `token_version` claim
  (`signRiderToken`, L35-41) — works only while `riders.token_version` is 0/null.
- To identify the exact branch next session:
  1. Capture the toast: listen for `div[role="status"]` texts (or `console`), or
  2. temporarily log the `acceptOrder` return value server-side, or
  3. probe the DB rows right after the click (orderB fields `rider_id`, `order_status`,
     `rapido_booked_at`; rider `is_online`, `token_version`).

## Failure B — batch-posthoc-merge "Case 1" (banner missing)

- File/test: `src/tests/e2e/batch-posthoc-merge.spec.ts:235` (e2e-src project), fails at line 249:
  `locator('text=Both stops already with')` not visible within 40 s (5 s dashboard poll).
- **Important behaviour change vs the pre-fix run:** in the earlier run (WITH the DRIVING
  bug still in code) this test got PAST the banner and figures (lines 249-279) and failed
  at the merge click with `combineHeldPair failed: Failed to merge: Route unavailable —
  merge blocked.` (line 296). Now, with routes restored, it fails EARLIER: the banner
  never appears.
- Code path for the banner: `getLostBatchAlerts` (`src/app/actions/ownerActions.ts:~930-1024`)
  → `resolveBatchGate('owner:alerts', resto, pairs, estimateOnlyMatrixFetch, {includeFirstPrep:true})`
  → `computeBatchGate` (`src/lib/batchMatrix.ts:187-214`) falls back to pure haversine
  estimates (`estimateOnlyMatrixFetch` returns null, `batchMatrix.ts:280`; `getLeg`
  fallback line 207-208). **No Google route call is involved** — so the DRIVE fix did not
  change this verdict directly; the timing/cache/state must be the difference.
- Primary suspect — snapshot cache staleness (`src/lib/batchMatrix.ts:58, 99-106, 216-238`):
  `shouldRecompute` returns the **cached verdicts for up to `SNAPSHOT_MIN_TTL_MS` (60 s)**
  even when the pair stamp changed; the cache is a module-level `Map` inside the dev
  server process that survives across tests and runs. If the 'owner:alerts' scope was
  polled shortly before the seeded pairs existed, the fresh pairs can be judged by the
  old (empty) verdict map, and the 40 s test window may close before the 60 s TTL lets a
  recompute through. **UNVERIFIED** but matches exactly the flapping note in the spec
  (lines 254-256) and the hygiene comment (lines 129-131).
- Secondary suspect: DB state leftovers from other specs running before it in the same
  session (cod-revenue seeds `vcq_*`; its `afterAll` deletes them, but a killed run skips
  it — the batch spec's own hygiene sweep only matches `E2EMG%` names, lines 132-146).
- 5 more tests did not run: the file is `test.describe.serial` (line 234) — Case 1 failing
  skips Cases 2-6 (lines 354, 487, 527, 552, 572).
- Suggested next steps: run the file standalone (`--workers=1`, single file) and see if
  the banner appears; if yes, it is cache/order state, not the estimate math. Consider
  clearing `clearBatchMatrixCaches()` on seed, or making the test tolerate >60 s, or
  fixing `shouldRecompute` to recompute immediately when the stamp changed (current
  behaviour deliberately debounces — see file header comment lines 1-5).

## Previously documented failures (unchanged; not re-run today)

1. **Owner login tests — 4 tests fail with "Invalid password"**
   (`src/tests/e2e/admin-plan-page.spec.ts:13`, `login-during-grace.spec.ts:17`,
   `owner-rider-smoke.spec.ts:53` and `:64`).
   Cause: app prefers the stored `owner_credentials.password_hash` over the
   `ADMIN_PASSWORD` env var (`src/app/actions/authActions.ts` `verifyOwnerPassword`
   ~lines 45-60); the .env `ADMIN_PASSWORD` is stale because the password was changed
   through the app. Fix: put the current password in `.env` as `ADMIN_PASSWORD` (user
   said they would), or clear/rotate the `owner_credentials` row for E2E.
2. **`tests/rider-trip-sim.spec.ts` — needs a manually started instrumented dev server**
   on port 3010 (hardcoded `TARGET = 'http://localhost:3010'`; `playwright.config.ts`
   has no 3010 `webServer`; fetch-tap writes `FETCH_TAP_LOG`). Without it:
   `ERR_CONNECTION_REFUSED`. Also: lint error `prefer-const` at line 68 (untracked file).
3. **`src/tests/e2e/failure-path-sweep-14.spec.ts:53` — stale expectation.** Asserts
   `/fee will be confirmed/i` but `CheckoutForm.tsx` now shows the local haversine
   estimate ("Location Verified (In Range)" + ₹) since commit `b8a0917` (A4a). The
   asserted string no longer exists anywhere in `src/`.
4. **`discount-offer.spec.ts` cold-compile flake** — first hit of `/checkout` on a fresh
   dist dir exceeded the test's hard 10 s `waitForURL`; passed warm. Not a product bug.

## Deploy warning

HEAD `2fcfd9a` (master) contains the invalid `'DRIVING'` value. **Do not deploy master as-is.**
The `DRIVE` fix exists only on branch `fix/routes-travel-mode-drive` (not merged). Also note E2E servers
were run with `NEXT_DIST_DIR=.next-e2e` because a manually running `next dev` (port 3010)
holds the default `.next` dir lock.

## Full-run status snapshot (from this session)

- Before fix, all 3 gate projects: 59 passed / 9 failed / 5 did not run (of 73).
- After fix (targeted rerun of the 3 route-affected files): 7 passed / 2 failed / 5 skipped.
- Never yet re-run after the fix: the auth-dependent 4, rider-trip-sim, failure-path-sweep-14
  (expected to behave exactly as listed above; none are related to the DRIVE fix).
