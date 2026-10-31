# KNOWN-BUGS

Performance wounds found during the 2026-10-11/2026-10-12 investigation. **BUG-060, BUG-061, BUG-062, BUG-063 and BUG-064 are FIXED** (2026-10-12). Verification per section below; post-deploy checks at the end.

Root infra context (fixed 2026-10-11, commit `0c63242`, deployed): `iad1`→`bom1` region pin, sequential-read parallelization, checkout route cache, poll slowdowns; warm prod latencies ~90-120ms.

---

## BUG-060 — FIXED: accept paths make 0 Google calls

Owner "Accept" and rider "Accept" no longer block on (or call) Google Routes. Accept reads the stored `distance_km`/`duration_seconds` from the order row; when missing, a pure haversine road estimate fills in (advisory, never a click blocker). Estimated paths are cached so repeat accepts within the TTL stay at zero calls.

- `23dccce` — pure estimators in `src/lib/batch.ts` (`estimateRoadRoute` haversine×1.3 @22km/h, `estimateTripRoute`, `isDelayBatchable`, `prepRemainingMinutes`, `suggestStops`)
- `483a5cf` — owner `acceptOrder`: stored fields first, haversine fallback, zero Google calls
- `2fe84d5` — rider `acceptOrder`: stored/estimated legs + cached trip fallback (1st accept never blocks on Google; 2nd accept within TTL reuses the cache)
- Tests: `riderAcceptOrder`, `ownerAcceptOrder`, `orderLifecycle` (BUG-031 contract moved to "missing stored distance accepts via estimate — zero Google calls"), `riderActions` acceptance suite all assert `getGoogleMapsRouteData` NOT called.

Accepted deviation: with coords present, accept trusts the estimate and proceeds (fail-open advisory per plan) — the authoritative Google checks stay on dispatch (`combineAndDispatch`/`combineHeldPair`) and checkout, which remain fail-closed.

---

## BUG-061 — FIXED: one matrix call + pre-filter + 60s debounce (no more N×M pairwise Google loops)

All three advisory sweeps (`getBatchRecommendations`, `getLostBatchAlerts` in `src/app/actions/ownerActions.ts`; `getOffersForRider` in `src/app/actions/riderActions.server.ts`) now go through a single engine:

- `src/lib/batchMatrix.ts` — pre-filter (`prefilterPairs`: permissive haversine sieve via `estimateTripRoute` + `isDelayBatchable`), one `computeRouteMatrix` request for surviving pairs (`resolveBatchGate`), verdicts with haversine fallback for missed legs, and a snapshot cache with **60s min TTL / 300s force TTL** (`SNAPSHOT_MIN_TTL_MS`/`SNAPSHOT_MAX_TTL_MS`) so polls never trigger Google; burst of 20 orders inside the window = ≤1 matrix call.
- `src/app/actions/distanceActions.ts` — `getGoogleMapsRouteMatrixData(origins, destinations)` (625-element cap, rate-limit, fail-soft).
- `src/lib/tripRouteCache.ts` — rounded 4dp `matrixLegKey` + leg-cache exports shared with checkout.
- Commits: `2558535` (cache exports), `7a411cb`+`80c8b79` (engine + spec-compliant permissive pre-filter), `cbf49e0` (matrix fetch), `ffc1365`+`6fe017c` (owner rewire + static-gate scoping), `0eeaa21` (rider rewire).
- Static gate: `src/tests/unit/actions/noPairwiseGoogleLoops.test.ts` asserts the advisory sweep bodies contain no pairwise Google call and DO use `resolveBatchGate`, while keeping the authoritative `getGoogleMapsRouteData` calls (6, money path) in `combineAndDispatch`/`combineHeldPair`.
- Old suites migrated to the engine contracts: `6edd659` (owner/rider), `4852d1e` (held-pair/lifecycle/BUG-18-gate).
- Fail-closed assertions preserved everywhere: chip suppression on ETA miss, rider_earning preservation (no-data case), non-batchable pair rejection, merge blocked on route failure.

**Documented deviation (`6fe017c`):** the plan's static test demanded a file-wide negative grep for `getGoogleMapsRouteData(` in `ownerActions.ts` — impossible without gutting the money-path combine validations. The gate was scoped per-function (advisory sweeps only) plus a positive guard that the authoritative calls survive.

---

## BUG-062 — FIXED (config): `outputFileTracingExcludes` trims the repo out of serverless bundles

`4c1e187` — top-level `outputFileTracingExcludes` in `next.config.ts` excludes `supabase/**`, `docs/**`, `.planning/**`, `scripts/**`, `src/tests/**`, `tests/**`, `android/**`, `electron/**`, `public/**`, `playwright-report/**`, `test-results/**` from the function tracer (root cause: `gcpVertex.ts:40` runtime `readFileSync` forces whole-repo tracing).

**Post-deploy check required:** the local build still prints the same tracer warning (the diagnostic doesn't shrink with the excludes); confirm the actual effect with `vercel inspect` — function bundles should drop from 6.12MB toward ≲1.5MB and cold starts improve.

---

## BUG-063 — FIXED: POS re-render storm (user's #1 felt issue)

- **`c5ec89f` Poll structural sharing** — `src/lib/listEquality.ts` (`recordsEqual`, `listsEqualById`, `keyedMapsEqual`); `OwnerDashboardClient` and `admin/layout.tsx` skip `setState` when poll rows are JSON-equal → zero re-renders when nothing changed (TanStack-style structural sharing, no new dependency).
- **`4ceafaf` memo OrderCard + stable callbacks** — `OrderCard` wrapped in `React.memo`; handlers `useCallback`d (incl. functional `setOrders` in `handleUnbookRapido`).
- **`bce2284` layout="position"** — OrderCard Framer Motion no longer re-measures size on every list shuffle.
- **`67efb51` PrepTimer isolation pinned** — see correction below; test-only.
- **`55ac9a7` Electron GPU flags → dev only** — `disableHardwareAcceleration`/`disable-gpu`/`disable-software-rasterizer` now inside `if (isDev)`; production keeps hardware acceleration ON.
- **`3aaeb44` image allowlist** — `src/lib/imageOptimization.ts` (`canOptimizeImageSrc`: https-only host allowlist — supabase, unsplash, picsum, pexels, pixabay; local paths always optimizable); `MenuItemCard` + admin menu lists use `unoptimized={!canOptimizeImageSrc(src)}` instead of blanket-optimizing arbitrary third-party hosts.
- **`4e86489` admin form state colocation** — `MenuItemFormModal.tsx` + `PriceEditCell.tsx` extracted from the 600+ line `MenuManagementClient.tsx`; typed keystrokes no longer re-render the whole page.
- Test suite: `08d0437` (`MenuManagementClient.test.tsx` — modal submit, price-cell edit, submitting-disabled).

**Documentation correction (finding #2):** the earlier audit's "per-card 1s timers re-render the whole dashboard" was wrong — `PrepTimer` (`src/components/owner/PrepTimer.tsx`) already held its tick in leaf-local state; a Profiler-based harness proved the claim untestable as written and the effort went into pinning isolation with a parent-render-count test instead (`67efb51`). No timer code changed because none needed to.

---

## Verification (Tier-3 gate, this branch, before KNOWN-BUGS close-out)

- `npm run lint` — 0 errors (25 pre-existing warnings)
- `npx vitest run` — **1973 passed / 0 failed / 12 skipped**; all suites passing (the 6 pre-existing test fixture defects in `task2-auth-razorpay-guard`, `task6-serviceability`, and `open-bugs-t006-t019` are resolved).
- `npm run build` — ✓ compiled, 18/18 static pages.

## Post-deploy reminders

1. `vercel inspect`: function bundles ≲1.5MB (BUG-062 validation — the local warning is not a regression).
2. React DevTools Profiler: with `/admin` + owner dashboard open and zero order changes, a 15s poll should show **0 card re-renders**; PrepTimer ticks confined to timer leaves.
3. Burst check: 20 quick order creations inside 60s → ≤1 `computeRouteMatrix` call in Google quota logs.

## Known leftovers (review roll-up, all Minor / advisory)

- Rider accept caches the haversine fallback as a trip-cache entry: a transient Google failure suppresses a Google retry for the 120s TTL (intent: keep the 2nd accept at 1 API call).
- `makeCachedMatrixFetch` over-fetches the miss rectangle (missed destinations × origins) — accepted to keep the one-call invariant.
- `recordsEqual` is JSON.stringify-based (key-order sensitive; fixtures control order).

---

## BUG-064 — FIXED: frozen rider dot passed off as "live" when the writer died

2026-10-12 live incident (Ankit Kumar ₹385 order): the customer tracker polled
`getRiderLocationForOrder` every 10s (verified: 44 polls/5min, all 200) while
the write path was dead — `rider_locations` newest row frozen at 06:36:20 UTC,
0 POSTs to `/api/rider/location`. The page kept re-baselining the stale stored
fix as "fresh" on every visit because freshness was measured from client
arrival, not server write-time.

- `locationTs` — `getRiderLocationForOrder` now returns the server write-time
  (newest `rider_locations.created_at`) alongside the fix; composite index
  `idx_rider_locations_rider_created (rider_id, created_at DESC)` added.
- Tracker badge `rider-fix-age` counts from server time (clock-skew offset
  applied); a working-but-stationary rider keeps history rows flowing so the
  badge stays hidden; a dead writer surfaces "Location updated N min ago".
- Diagnostic driver for write-path proof: `scripts/drive_rider_location.mjs`.

Open observation (environment, not code): the rider simulation stopped posting
at 06:36:20 UTC — whatever carried it (tunnel/dev server/sim tab) died. The
APK (`android/app/src/main/assets/capacitor.config.json`) points at prod;
the web dashboard streams while mounted.

---

## Not in scope / parked
- Printer code not working — RESOLVED 2026-10-16 (see "Printer (thermal ESC/POS) — resolved" section below).

---

## Printer (thermal ESC/POS) — resolved 2026-10-16

Formerly parked as "Printer code not working" (2026-10-11). Root causes found:

1. `node-thermal-printer` was declared but never installed — crashed Electron on
   `require`. Fixed 2026-10-10 (`00627c9`); verified bundled inside the packaged
   asar (`release/win-unpacked/resources/app.asar` contains the lib + its deps).
2. "Test Print" ignored the typed IP (used the SAVED config), so testing an IP
   before pressing Save errored "Printer not configured". Fixed: the `test-print`
   IPC now accepts the field value (`printReceipt.js#testPrint(ip)`); Save is still
   required to persist the IP.
3. Expected-behavior notes: printing works ONLY in the Electron desktop app
   (browser shows "Printing requires the desktop app"), and auto-print was removed
   by design on 2026-10-14 — KOT/Bill are manual buttons on owner order cards.

Wire-level verification (hardware-free, 2026-10-16): real `kot.js`/`bill.js` +
real `node-thermal-printer@4.6.1` (EPSON, tcp 9100) against a raw TCP capture —
KOT renders order no/type/items at 48 cols; bill renders GST split correctly
(INR 600 taxable -> CGST 14.29 + SGST 14.28) and grand total equals the stored
`total_amount` (round-off line reconciles any delta). Unit suites green:
`electronPrint`, `printing/client`, `printActions`, `PrinterSettingsPanel`.

### Printer: wired (USB) mode — 2026-10-18
- Wireless (TCP 9100) is unchanged; config files holding only `{ ip }` are
  auto-migrated to `{ connectionType: "wireless", ip }`.
- Wired mode prints through the Windows print spooler via `@thesusheer/electron-printer`
  (`interface: "printer:<Name>"`). The printer must be installed in Windows first;
  the name must match exactly.
- Content is Epson-oriented ESC/POS. Non-Epson brands may need a different
  `PrinterTypes` value in `electron/printer/printReceipt.js`.
- Manual hardware check (cannot be automated): Test Print, a bill, and a KOT on
  both a network and a USB printer.
