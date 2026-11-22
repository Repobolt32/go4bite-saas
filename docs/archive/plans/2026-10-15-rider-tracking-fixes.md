# Rider Tracking Fixes — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make rider location tracking work end-to-end on the Android APK and make any future tracking failure visible to the rider instead of silent.

**Architecture:** Post-trip forensics (order `65d543ae-e9b5-4831-9a6d-b9906d3aaa80`, Oct 15 03:02-03:12 UTC) proved: (a) manually-dispatched orders never get a `route_polyline`, so the map draws a straight line and `recordRiderLocation` skips ETA stamps → ETA freezes; (b) the APK produced ZERO location writes for the whole trip while all four native failure paths (`permission denied` reject, `started:false`, `startForeground` exception, upload 4xx/network) are Logcat-only and invisible to JS/user. Fix (a) with a shared route-fetch helper + ETA fallback; fix (b) by surfacing native failures to the rider UI, then diagnose the actual device-side blocker via `adb logcat` (adb is installed at `%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe`).

**Tech Stack:** Next.js 16 server actions, Supabase (service-role writes via `record_rider_location` RPC), Capacitor Android (custom `LocationSync` plugin + foreground service), Vitest unit tests, Playwright e2e.

## Global Constraints

- Never delete/move files (AGENTS.md). `.planning/` read-only.
- No restaurant-specific values in code/migrations/tests; env-driven only.
- TypeScript strict, no `any`; server actions return `{ success, data?, error? }`.
- Each task: Tier-1 verify (`npm run lint` + `npx vitest run <touched test files>`); final task adds `npm run build`.
- Rider APK currently bakes `https://go4bite.vercel.app/rider/login` (verified in `android/app/src/main/assets/capacitor.config.json`); native uploads POST to `<origin>/api/rider/location`. Any APK rebuild = `npm run cap:sync` + `cd android; .\gradlew.bat assembleDebug` (+ install).

---

### Task 0: Device-side diagnosis (no code) — identify the silent blocker

**Files:** none (evidence only: phone's Logcat + DB watcher).

**Known facts:** APK built Oct 14 22:54 local, asset config points at prod. Plugin permission flow (`LocationSyncPlugin.java:76-101`) rejects the JS promise when fine location is denied; `doStartTracking` resolves `{started:false}` when Android 12+ blocks a background start (`:164-175`); `LocationSyncService.onStartCommand` silently `stopSelf()`s on `startForeground()` exceptions (`LocationSyncService.java:113-120`); `upload()` logs 401/HTTP/network failures only (`:219-236`). The hook does not surface any of these to the rider.

- [ ] **Step 1: Dump existing Logcat buffer (no trip needed).** Plug phone (USB debugging on), then:
  `& "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" devices`
  `& "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" logcat -d -v time | Select-String -Pattern "LocationSync|Capacitor|chromium" | Select-Object -Last 200`
  Look for: `startForeground() not allowed`, `Missing location permission`, `Upload rejected with 401`, `Upload failed with HTTP`, `Upload threw`, or silence (service never started).
- [ ] **Step 2: If buffer empty/stale, reproduce with a controlled trip:** `adb logcat -v time -s LocationSync:V Capacitor:V` streaming in one terminal; rider goes online on the APK → accept order → move ≥50 m; observe lines. Customer page + `node scripts/live_trip_watch.mjs` watch DB in parallel.
- [ ] **Step 3: Record verdict** (which failure mode fired; if "service never started": inspect via `chrome://inspect` WebView console whether `trackingActive` was true / `Capacitor.isNativePlatform()` seen). This verdict selects the T3 emphasis but T1/T2/T3 proceed regardless.

**Success criteria:** one Logcat line (or its absence) pins the device-side root cause; ticket the finding in the execution log.

---

### Task 1: One shared "ensure route polyline" helper used by EVERY path into `out_for_delivery`

**Files:**
- Create: `src/lib/orderRoute.ts`
- Modify: `src/app/actions/riderActions.server.ts:502-518` (replace inline block)
- Modify: `src/app/actions/ownerActions.ts` (manual dispatch, riderless branch ~229-248 and rider branch ~285-301)
- Test: `src/tests/unit/lib/orderRoute.test.ts` (new); extend `src/tests/unit/actions/bug-046-dispatch-atomic.test.ts` and/or `ownerSearchDispatch.test.ts` with a "fetch called" assertion (follow existing `vi.mock` patterns in those files).

**Interfaces:**
- Produces: `ensureOrderRoutePolyline(orderId: string): Promise<string | null>` — reads order `lat/lng/route_polyline`; returns existing polyline if set; if missing and dest coords exist, calls `fetchRoutePolyline(resto.lat, resto.lng, lat, lng)` (`src/app/actions/distanceActions.ts:147-173`), then `supabaseAdmin.from('orders').update({ route_polyline, route_fetched_at }).eq('id', orderId)`; best-effort — catches/logs, returns `null` on failure. No retries inside.
- Consumes: `getRestoCoordinates()`, `fetchRoutePolyline`, `supabaseAdmin`, `logger` (same imports as `riderActions.server.ts:502-518`).

- [ ] **Step 1: Write failing test** `orderRoute.test.ts`: (a) returns existing `route_polyline` without calling `fetchRoutePolyline`; (b) missing polyline + dest coords → fetches, updates row, returns encoded; (c) fetch throws → returns `null`, never throws.
- [ ] **Step 2: Run** `npx vitest run src/tests/unit/lib/orderRoute.test.ts` → FAIL (module missing).
- [ ] **Step 3: Implement `src/lib/orderRoute.ts`** (as per Interfaces).
- [ ] **Step 4: Run test → PASS.**
- [ ] **Step 5: Swap `riderActions.server.ts` inline block for `await ensureOrderRoutePolyline(orderId)`** (keep existing `out_for_delivery` guard order; keep best-effort semantics).
- [ ] **Step 6: Call it from both manual-dispatch branches in `ownerActions.ts`** — after the order-status update succeeds, `void ensureOrderRoutePolyline(orderId)` or awaited in try/catch (do NOT fail the dispatch if route fetch fails). In the batch sibling branch loop over every dispatched order id.
- [ ] **Step 7: Extend dispatch unit tests** — mock `@/lib/orderRoute`, assert called once per dispatched order.
- [ ] **Step 8: Verify + commit** `npx vitest run src/tests/unit/lib/orderRoute.test.ts src/tests/unit/actions/bug-046-dispatch-atomic.test.ts src/tests/unit/actions/ownerSearchDispatch.test.ts` + `npm run lint`; commit: `fix(tracking): fetch route polyline on manual dispatch via shared helper`.

---

### Task 2: ETA keeps recomputing even when the polyline is missing

**Files:**
- Modify: `src/lib/riderLocationWrite.ts:44-54` (the `if (!order.route_polyline) return []` gate)
- Test: `src/tests/unit/lib/riderLocationWrite.test.ts`

**Interfaces:**
- Consumes: `haversineKm`, `ROAD_FACTOR_KM`, `ASSUMED_TWO_WHEELER_KMPH` from `src/lib/batch.ts` (exists).
- Produces: when `route_polyline` is null but the order has `lat/lng`, stamp `eta_minutes = max(1, ceil(((haversineKm(fix, dest) * ROAD_FACTOR_KM) / avgSpeedKmh) * 60))` with `avgSpeedKmh` fallback 22.

- [ ] **Step 1: Add failing test** — no-polyline order + fix → expects a stamp with straight-line-derived ETA (e.g., 2.0 km away → ceil(2.0*1.3/22*60) = 8).
- [ ] **Step 2: Run → FAIL.**
- [ ] **Step 3: Implement fallback branch** (keep polyline path as-is when present; skip only when dest coords missing).
- [ ] **Step 4: Run test → PASS** (including existing polyline cases unchanged).
- [ ] **Step 5: Verify + commit** `npx vitest run src/tests/unit/lib/riderLocationWrite.test.ts` + lint; commit: `fix(tracking): straight-line ETA fallback when route polyline missing`.

---

### Task 3: Never fail silently — native tracking errors reach the rider UI

**Files:**
- Modify: `src/hooks/useBackgroundLocation.ts` (native branch 233-298)
- Modify: `android/app/src/main/java/com/resto/rider/locationsync/LocationSyncService.java` (emit upload errors)
- Modify: `android/app/src/main/java/com/resto/rider/locationsync/LocationSyncPlugin.java` (forward + register listener)
- Test: `src/tests/unit/hooks/useBackgroundLocation.test.tsx` (replace HUNT-M14 assumptions)

**Interfaces:**
- JS → native → JS: new Capacitor event `uploadError` `{ code: number | 'network' }`, fired by the service after 3 consecutive failed uploads (reset on success), forwarded by the plugin via `notifyListeners`; also emitted once before the service stops itself in the `startForeground` catch (`LocationSyncService.java:113-120`).
- Hook behavior: (a) `LocationSync.startTracking(...)` rejects → `onLocationErrorRef.current?.(message)` (visible); (b) resolves `{started:false}` → same; (c) `uploadError` listener → same message class ("Location sync is failing — check connection/login"). (d) guard: if derived upload origin is not `http(s)` (i.e. `capacitor://`, `file:` — cannot ever reach a server) → do not start native tracking; call `onLocationError` immediately.

- [ ] **Step 1: Write failing hook tests:** reject → onLocationError called; `{started:false}` → called; `uploadError` event → called; bad origin → not started + error.
- [ ] **Step 2: Run → FAIL.**
- [ ] **Step 3: Implement hook changes** (small helper `resolveUploadBaseUrl(origin)`; wire listener with cleanup).
- [ ] **Step 4: Java changes** — service: `AtomicInteger uploadFailures`; on >=3 `notifyUploadError(code)` via a new static `UploadErrorListener` (mirror `FixListener` pattern, WeakReference); plugin: `load()` registers it → `notifyListeners("uploadError", data)`; add `@Override handleOnDestroy` cleanup if needed.
- [ ] **Step 5: Run hook tests → PASS; lint.**
- [ ] **Step 6: Rebuild + install APK** (user-run): `npm run build` → `$env:CAPACITOR_SERVER_URL="https://go4bite.vercel.app/rider/login"; npm run cap:sync` → `cd android; .\gradlew.bat assembleDebug` → install.
- [ ] **Step 7: Commit** `feat(rider): surface native location-sync failures instead of silent Logcat-only`.

---

### Task 4: End-to-end proof on a real trip + docs touch-up

**Files:**
- Modify: `NEXT-SESSION-BUILD.md` (APK recipe: prod URL default; note dev-server dependency for LAN builds)
- Modify: `.env.example` (note `CAPACITOR_SERVER_URL` is build-time only; non-`NEXT_PUBLIC_` vars are NOT readable in browser bundles)

- [ ] **Step 1:** User places a COD order; owner dispatches (manual path — exercises Task 1); rider accepts on the fresh APK.
- [ ] **Step 2:** Watch `node scripts/live_trip_watch.mjs` + customer page: expect `route_polyline` set within seconds of dispatch, rider fixes arriving ≤ 15 s apart, `eta_minutes` decreasing, road polyline on the map.
- [ ] **Step 3:** Stop GPS (or kill app) mid-trip → expect rider-visible failure signal within ~30 s (Task 3), not silence.
- [ ] **Step 4:** `npm run lint && npm run test && npm run build` (Tier 3) + `npm run test:e2e:smoke`.
- [ ] **Step 5: Commit docs.**

---

## Verification

- Tier 1 after each code task (lint + touched vitest).
- Tier 2 (`npm run build`) after Task 3 (JS+bundle touch).
- Tier 3 at Task 4 end; E2E smoke for the tracking specs (`tests/rider-trip-sim.spec.ts`, `tests/live-rider-movement.spec.ts`, `tests/tracker-staleness-vc.spec.ts`).
- Live acceptance = a real trip with moving dot, road polyline, ETA decreasing, and a visible failure state when GPS stops.
