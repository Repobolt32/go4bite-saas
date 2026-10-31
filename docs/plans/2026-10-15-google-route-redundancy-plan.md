# Google Route Redundancy Elimination — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate the duplicate per-order Google Compute Routes call by requesting the route polyline in the checkout call and storing it on the order, so trip-start/dispatch never issues a second call — **without breaking rider-location updates on the order tracking page**.

**Architecture:** The checkout pricing call (`getGoogleMapsRouteData`) gains `routes.polyline.encodedPolyline` in its field mask (officially $0 — Compute Routes is billed per request, not per field) and returns the polyline. `createOrder` persists it to `orders.route_polyline` via a post-insert best-effort update. `ensureOrderRoutePolyline` is untouched: its existing early-return (`orderRoute.ts:29`) now starves the trip-start call for all new orders, while remaining the fallback for pre-fix orders, proximity-override orders, and any store failure. The tracking pipeline (`recordRiderLocation` → `record_rider_location` RPC → `latest_lat/lng` + ETA-along-polyline → tracking page poll) is verified end-to-end as untouched or improved.

**Tech Stack:** Next.js App Router server actions, Supabase (Postgres RPC), Vitest, Playwright, Google Routes API v2 (`directions/v2:computeRoutes`).

## Global Constraints

- **User constraint (highest priority):** rider location must keep updating on the order tracking page (`/track/order/[id]`) — marker (`latest_lat/latest_lng`), route line (`route_polyline`), and live ETA must all keep working.
- No restaurant-specific values in code/migrations/tests (AGENTS.md template rules).
- No destructive migration changes; **no rewrite of `create_order_with_items`** (see Decision D2 in Research Appendix).
- `src/lib/razorpay.ts` and auth code untouched.
- TypeScript strict — no `any`.
- Verification tiers per AGENTS.md: Tier 1 (lint + touched tests) after each task; Tier 2 (+ build) at Task 3.
- Context7 MCP was requested for doc research; Context7 has **no Routes API v2 index** (checked: 3 resolve attempts returned only JS/legacy/unofficial libs). Official Google docs were therefore retrieved via `tvly` (tavily, authenticated) from `developers.google.com`. Results recorded in the Research Appendix below — implementers do not need to re-verify.

## Tracker Safety Analysis (adversarial — why rider tracking cannot stop)

The user constraint is a hard gate. Every failure mode was walked; the plan has **no path that stops the rider marker**, because the marker does not depend on anything this plan changes:

| # | Potential break | Why it cannot happen / how it degrades |
|---|---|---|
| T1 | Marker (`latest_lat/lng`) stops updating | Written by `record_rider_location` RPC on **every** rider ping (`riderLocationWrite.ts:72`), independent of Google and independent of whether `route_polyline` exists. This plan touches neither the writer, the RPC, nor the ping source. |
| T2 | Polyline stored at checkout is wrong geometry | Checkout call body is **byte-identical** to today's trip-start fetch (origin=resto, dest=order `lat/lng`, `DRIVE`, `SHORTER_DISTANCE`) and both paths pick the route via the same `pickShortestRoute`. Same geometry, same encoding (field mask requests `polyline.encodedPolyline`; `polylineEncoding` defaults to `ENCODED_POLYLINE` — the encoding `decodePolyline` already consumes). |
| T3 | Stored polyline goes stale (address changed after checkout) | **Impossible — verified:** `orders.lat/lng` are written exactly once, in the insert payload (`orderActions.ts:373`); grep over `src/` found no `.update()` touching `orders.lat/lng` (only a test writing `rider_locations.current_location`), and no migration/trigger rewrites them. There is no address-edit feature. |
| T4 | Store write fails or Google omits the polyline | `route_polyline` stays NULL → `ensureOrderRoutePolyline` does **not** early-return → dispatch/startRiding fetches exactly as today (fallback tests `orderRoute.test.ts:58-125`). Status quo preserved. |
| T5 | Polyline present but wrong/un-decodable | `recordRiderLocation` already guards `points.length >= 2` and otherwise uses straight-line ETA (`riderLocationWrite.ts:52-67`); the marker still moves. Degradation = today's documented fallback, never a frozen tracker. |
| T6 | Trip-start behavior change surprises `startRiding` | `startRiding` still awaits `ensureOrderRoutePolyline` (`riderActions.server.ts:506`) — it now short-circuits on the stored value instead of fetching. Its return value is unused; the location stamp right after is untouched. |
| T7 | Typing/cache regression compiles but misbehaves at runtime | Leg-cache widening is type-only; cached values gain an optional key. All 15+ test mocks lack `polyline`, so the store path stays dormant everywhere except the new dedicated tests. |

**Bottom line:** worst achievable outcome of any failure inside this plan is *route-line/ETA fallback to today's straight-line behavior*. The marker keeps writing, the page keeps polling, tracking keeps updating.

## Cost Table (handoff TODO item)

| Per fresh order/trip | Before | After |
|---|---|---|
| Compute Routes (checkout pricing) | 1 | 1 (**now also returns polyline**) |
| Compute Routes (trip-start/dispatch) | 1 | **0** |
| Route Matrix (dispatch batch gate) | 1 | 1 (unchanged) |
| Map JS loads (Dynamic Maps) | 2 | 2 (unchanged) |
| Tracking-page opens (`n`) | n | n (unchanged, $0) |
| **Google Routes calls total** | **2** | **1 (−50%)** |

---

## Research Appendix (verified — do not re-research)

### Official Google docs (retrieved 2026-10-15 via `tvly extract/search`, URLs live)

1. **Billing is per-request, field mask is free.** [Routes API Usage and Billing](https://developers.google.com/maps/documentation/routes/usage-and-billing): *"Compute Routes requests are billed for each **Request**. … The features you use determine which SKU category is billed: **Essentials**: requests that use only basic features with a maximum of 10 intermediate waypoints. **Pro**: advanced features such as `TRAFFIC_AWARE`/`TRAFFIC_AWARE_OPTIMAL`. **Enterprise**: two-wheel routing or large vehicle routing."* Response field-mask fields are not billing features → adding `routes.polyline.encodedPolyline` costs **$0** and keeps the request in the Essentials SKU (the code already sends `travelMode: DRIVE` precisely to stay Essentials — commits `76553ae`, `8fd0af5`).
2. **The exact combined field mask is Google's own production example.** [Method: computeRoutes](https://developers.google.com/maps/documentation/routes/reference/rest/v2/TopLevel/computeRoutes): *"Field mask of Route-level duration, distance, and polyline (an example production setup): `X-Goog-FieldMask: routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline`"*.
3. **Reference routes return ordinary `Route` objects.** Same page: `requestedReferenceRoutes[]` *"Specifies what reference routes to calculate as part of the request **in addition to the default route** … look for `routeLabels` on the resulting routes."* `SHORTER_DISTANCE` is supported for `DRIVE`. Polyline is a standard `Route` field, selected via field mask; `polylineEncoding` defaults to `ENCODED_POLYLINE`. Live production proof already exists: `fetchRoutePolyline` sends a byte-identical body with `requestedReferenceRoutes: ['SHORTER_DISTANCE']` and has received polylines 14 times (`orders.route_polyline IS NOT NULL`).

### Code facts (line-verified this session)

| Fact | Location |
|---|---|
| Checkout route call, field mask **without** polyline | `src/app/actions/distanceActions.ts:121-130` (mask at `:129`) |
| Identical trip-start call **with** polyline | `src/app/actions/distanceActions.ts:157-166` (`fetchRoutePolyline`, `:165`) |
| Proximity override → returns no polyline | `distanceActions.ts:111-114` |
| `GoogleRoute.polyline` already declared in type | `distanceActions.ts:24` (so `ValidRoute.polyline` is typed — no cast needed) |
| `RouteData` = `{ distanceKm; durationSeconds }` | `src/lib/distance.ts:1-4` |
| Pricing computes route through leg cache | `src/app/actions/orderActions.ts:209-218` (`fetchLegRouteCached`) |
| `ComputedOrderPricing` type | `orderActions.ts:106-118` (single `ok:true` return at `:233-243`) |
| Order insert: **explicit column list** — `route_polyline` not insertable via `p_order` | `supabase/migrations/20260930000000_orders_restaurant_id.sql:66-100` |
| `20260930000000` is the **last** migration defining `create_order_with_items` | verified: 5 defs total (`20260530000100`, `20260619000000`, `20260919000008`, `20260920000002`, `20260930000000`); none later |
| Leg cache typed narrowly `{distanceKm, durationSeconds}` | `src/lib/tripRouteCache.ts:34-50, 66-78` |
| Trip-start early-return starves 2nd call if polyline exists | `src/lib/orderRoute.ts:29` |
| `ensureOrderRoutePolyline` callers | `riderActions.server.ts:506` (startRiding), `ownerActions.ts:250, :360` (both dispatch branches) |
| **Rider location writer** (marker + ETA) reads `route_polyline`, straight-line fallback if null | `src/lib/riderLocationWrite.ts:37-70`, RPC write at `:72` |
| Tracking page selects `route_polyline`, `latest_lat`, `latest_lng` | `src/app/actions/trackActions.ts:117, 220` |
| Tracking page passes polyline to map; polls | `src/app/track/order/[id]/page.tsx:88, 182`; `OrderTracker.tsx:254`; `LiveRiderMap.tsx:65` |
| `route_fetched_at` written only by `orderRoute.ts:38`, **never read for logic** | grep-verified repo-wide (types/migration/docs/tests only) |
| `route-audit.spec.ts` is a page smoke test — no Google-call assertions | read in full |
| `quoteDeliveryFee` / `quoteOrder` / `ownerActions`×6 use `distanceKm` only | `distanceActions.ts:198-202`, `orderActions.ts:261-270`, `ownerActions.ts:788-1173` |
| Test mocks: every mock of `getGoogleMapsRouteData` returns `{distanceKm, durationSeconds}` (no polyline) | 15+ sites — additive optional field ⇒ zero behavior change in existing tests |
| Existing coverage chain for the user constraint | `orderRoute.test.ts:47` (early-return, no Google), `:58` (fallback fetch), `riderLocationWrite.test.ts` (ETA from polyline + fallback), `riderActions.test.ts:1307,1345` (startRiding wiring), `trackActions-rider-location.test.ts` |

### Decisions made (with rationale)

- **D1 — Field mask extended unconditionally** (even for `quoteDeliveryFee` pin-drop calls): free of charge, keeps one code path; the extra ~2–6 KB response per call is negligible and callers simply ignore the field.
- **D2 — Store polyline via post-insert `UPDATE` in `createOrder`, NOT a migration that rewrites `create_order_with_items`.** The RPC has an explicit column list, so the naive approach is a full-function `CREATE OR REPLACE`. This repo has been bitten before: the 2026-09-30 parity port documented a function rewrite that **reverted the HUNT-004 total guard**. Rewriting a security-sensitive function (HUNT-004 guard + idempotency + tenant stamping + search_path pin + revoke/grant posture) to persist a non-critical enrichment field is a bad trade. The update is best-effort (failure → dispatch fallback already exists) and happens before the row is ever dispatched, so atomicity is irrelevant. **No migration is required** — `route_polyline` column already exists (`20261015120000_tracking_pipeline.sql`), `database.types.ts` already types it.
- **D3 — `route_fetched_at` stays `NULL` for checkout-stored polylines** (handoff acceptance): it is informational and only ever stamped by `ensureOrderRoutePolyline`; nothing reads it.
- **D4 — Proximity-override path returns `polyline: null`** → no store → dispatch-time fallback fetch owns sub-22 m hops (rare, one call, unchanged from today).
- **D5 — `getGoogleMapsTripRouteData`, matrix calls, `fetchRoutePolyline`, map-load counts: untouched.** Out of scope; `fetchRoutePolyline` remains the fallback.

---

## File Structure

| File | Change | Responsibility |
|---|---|---|
| `src/lib/distance.ts` | modify `RouteData` | Add optional `polyline` field (additive — all consumers unaffected) |
| `src/app/actions/distanceActions.ts` | modify `:113, :129, :137` | Request + parse + return polyline from the checkout call |
| `src/lib/tripRouteCache.ts` | widen `legCache` typing to `RouteData` | Let cached legs carry the polyline through |
| `src/app/actions/orderActions.ts` | modify type + pricing return + post-RPC update | Persist polyline on the new order |
| `src/tests/unit/actions/distanceActions.test.ts` | add 2 tests | Field-mask + return-shape + proximity-null |
| `src/tests/unit/actions/orderActions.test.ts` | add 2 tests | Store-on-create + skip-when-null |
| `AGENTS.md` | add 1 safety rule | Process rule: no duplicate billable API calls |

---

### Task 1: Request + return polyline from `getGoogleMapsRouteData`

**Files:**
- Modify: `src/lib/distance.ts:1-4`
- Modify: `src/app/actions/distanceActions.ts:113,129,137`
- Test: `src/tests/unit/actions/distanceActions.test.ts`

**Interfaces:**
- Produces: `RouteData { distanceKm: number; durationSeconds: number; polyline?: string | null }` — consumed by Task 2 (`computeOrderPricing` → `createOrder`).

- [x] **Step 1: Write the failing tests** (append to the `describe('distanceActions')` block, after the `'should handle missing duration field gracefully'` test):

```ts
it('requests the polyline in the field mask and returns it (single-call route reuse)', async () => {
  process.env.GOOGLE_MAPS_API_KEY = 'test-key';
  const mockFetch = vi.fn().mockResolvedValue({
    json: () => Promise.resolve({
      routes: [{ distanceMeters: 2500, duration: '180s', polyline: { encodedPolyline: 'enc_route' } }],
    }),
  });
  vi.stubGlobal('fetch', mockFetch);

  const result = await getGoogleMapsRouteData(24.79, 85.01, 24.8, 85.02);

  const [, init] = mockFetch.mock.calls[0] as [string, { headers: Record<string, string> }];
  expect(init.headers['X-Goog-FieldMask']).toBe(
    'routes.distanceMeters,routes.duration,routes.routeLabels,routes.polyline.encodedPolyline'
  );
  expect(result).toEqual({ distanceKm: 2.5, durationSeconds: 180, polyline: 'enc_route' });
});

it('proximity override returns polyline: null so the trip-start fallback still owns short hops', async () => {
  process.env.GOOGLE_MAPS_API_KEY = 'test-key';
  const mockFetch = vi.fn();
  vi.stubGlobal('fetch', mockFetch);

  const result = await getGoogleMapsRouteData(24.79, 85.01, 24.79, 85.01);

  expect(mockFetch).not.toHaveBeenCalled();
  expect(result).toEqual({ distanceKm: 0.01, durationSeconds: 60, polyline: null });
});
```

- [x] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run src/tests/unit/actions/distanceActions.test.ts`
Expected: FAIL — first test: `X-Goog-FieldMask` mismatch (`routes.routeLabels` only) and `polyline` property missing in `toEqual`; second test: `polyline` property missing.

- [x] **Step 3: Implement**

In `src/lib/distance.ts`, replace `RouteData`:

```ts
export interface RouteData {
  distanceKm: number;
  durationSeconds: number;
  /** Encoded road polyline when Google returned one; null/absent otherwise (proximity override, mocks, API omission). */
  polyline?: string | null;
}
```

In `src/app/actions/distanceActions.ts`:

1. Proximity override (`:113`) becomes:
```ts
    return { distanceKm: 0.01, durationSeconds: 60, polyline: null };
```
2. Field mask (`:129`) becomes:
```ts
    'routes.distanceMeters,routes.duration,routes.routeLabels,routes.polyline.encodedPolyline'
```
3. Final return (`:137`) becomes:
```ts
  return { distanceKm, durationSeconds, polyline: shortestRoute.polyline?.encodedPolyline ?? null };
```

No cast needed: `ValidRoute` extends `GoogleRoute`, which already declares `polyline?: { encodedPolyline?: string }` (`:24`).

- [x] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/tests/unit/actions/distanceActions.test.ts`
Expected: PASS (all existing tests + 2 new). Existing tests use property assertions (`result!.distanceKm`), not `toEqual` on `RouteData`, so the additive field breaks nothing.

- [x] **Step 5: Tier-1 gate + commit**

Run: `npm run lint`
Expected: no errors.

```bash
git add src/lib/distance.ts src/app/actions/distanceActions.ts src/tests/unit/actions/distanceActions.test.ts
git commit -m "feat(distance): checkout route call returns polyline (field mask, $0 extra)"
```

---

### Task 2: Persist polyline on order creation

**Files:**
- Modify: `src/lib/tripRouteCache.ts:1,34-50,66-78`
- Modify: `src/app/actions/orderActions.ts:106-118, :217-218, :233-243, after `:402``
- Test: `src/tests/unit/actions/orderActions.test.ts`

**Interfaces:**
- Consumes: `RouteData.polyline` (Task 1).
- Produces: `ComputedOrderPricing.routePolyline: string | null`; `orders.route_polyline` set on every new order whose Google route returned a polyline.

- [x] **Step 1: Write the failing tests** (append inside `describe('createOrder')` in `orderActions.test.ts`):

```ts
it('stores the checkout route polyline on the new order (trip start will skip its Google call)', async () => {
  distanceMocks.getGoogleMapsRouteData.mockResolvedValueOnce({
    distanceKm: 2.5,
    durationSeconds: 300,
    polyline: 'ENC_CHECKOUT',
  });

  const result = await createOrder({ ...validInput, lat: 24.791, lng: 85.011 });

  expect(result.success).toBe(true);
  expect(mocks.mockUpdate).toHaveBeenCalledTimes(1);
  expect(mocks.mockUpdate).toHaveBeenCalledWith({ route_polyline: 'ENC_CHECKOUT' });
});

it('skips the polyline store when Google returned none (proximity/failure) — dispatch fallback stays authoritative', async () => {
  distanceMocks.getGoogleMapsRouteData.mockResolvedValueOnce({
    distanceKm: 2.5,
    durationSeconds: 300,
  });

  const result = await createOrder({ ...validInput, lat: 24.792, lng: 85.012 });

  expect(result.success).toBe(true);
  expect(mocks.mockUpdate).not.toHaveBeenCalled();
});
```

Notes for the implementer:
- Distinct `lat/lng` values give each test a fresh `legKey` — the module-level `legCache` is shared across tests in this file and is **not** cleared in `beforeEach` (known test-isolation quirk, see `docs/plans/2026-10-12-open-bug-test-suite-repair.md:129`). Reusing `validInput`'s coordinates would hit a stale cache entry and the `mockResolvedValueOnce` would be ignored.
- The mock chain (`orderActions.test.ts:136-198`) returns `chain` from `.update().eq()`, so `await` resolves and `routeError` is `undefined` → no warn. Existing tests' default mock (no polyline) keeps the store path dormant ⇒ zero changes to their behavior.

- [x] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run src/tests/unit/actions/orderActions.test.ts`
Expected: FAIL — first new test: `mockUpdate` called 0 times (property not yet threaded); second test fails only if `success` is false (it should pass even before the fix — it asserts an absence; that is acceptable as a guard, the first test is the red one).

- [x] **Step 3: Implement**

**3a. `src/lib/tripRouteCache.ts`** — widen the leg-cache types to `RouteData`:

```ts
import type { RouteData, TripRouteData } from '@/lib/distance';
```
```ts
const legCache = new Map<string, CacheEntry<RouteData>>();

export function getCachedLegRoute(key: string): RouteData | null {
```
```ts
export function setCachedLegRoute(key: string, leg: RouteData): void {
```
```ts
export async function fetchLegRouteCached(
  key: string,
  call: () => Promise<RouteData | null>,
): Promise<RouteData | null> {
```

(Import already exists at `:1` for `TripRouteData`; add `RouteData` to it.)

**3b. `src/app/actions/orderActions.ts`**

1. `ComputedOrderPricing` (`:106-118`) — add after `durationSeconds: number;`:
```ts
      routePolyline: string | null;
```
2. In `computeOrderPricing`, after `const durationSeconds = routeData.durationSeconds;` (`:218`):
```ts
  const routePolyline = routeData.polyline ?? null;
```
3. In the `ok: true` return (`:233-243`), add after `durationSeconds,`:
```ts
    routePolyline,
```
4. In `createOrder`, immediately after `logger.log(`[createOrder] SUCCESS: ...`)` (`:402`), before the cookie block:

```ts
  // Persist the checkout-computed road route with the order so trip start
  // (ensureOrderRoutePolyline) early-returns instead of paying for a second
  // Compute Routes call. Best-effort enrichment: if this write fails the
  // dispatch-time fallback fetch still runs, so never fail the order for it.
  // route_fetched_at intentionally stays NULL — it marks trip-start fetches.
  if (pricing.routePolyline) {
    const { error: routeError } = await supabaseAdmin
      .from('orders')
      .update({ route_polyline: pricing.routePolyline })
      .eq('id', orderId);
    if (routeError) {
      logger.warn('[createOrder] route_polyline store failed (non-fatal):', routeError.message);
    }
  }
```

- [x] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/tests/unit/actions/orderActions.test.ts src/tests/unit/actions/orderActions.quote.test.ts src/tests/unit/lib/tripRouteCache.test.ts`
Expected: PASS — quote tests unaffected (`quoteOrder` builds its response from explicit fields; polyline never leaves the server), cache tests unaffected (`{distanceKm, durationSeconds}` literal is assignable to `RouteData`).

- [x] **Step 5: Tier-1 gate + commit**

Run: `npm run lint`
Expected: no errors.

```bash
git add src/lib/tripRouteCache.ts src/app/actions/orderActions.ts src/tests/unit/actions/orderActions.test.ts
git commit -m "feat(order): store checkout route polyline on create — kills trip-start route call"
```

---

### Task 3: Verification gate — tracking pipeline intact (user constraint) + no regressions

**Files:** none modified. This task produces evidence, not code.

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces: passing verification record (attach output to the PR/summary).

- [x] **Step 1: Run the constraint chain suites**

Run:
```
npx vitest run src/tests/unit/actions/distanceActions.test.ts src/tests/unit/actions/orderActions.test.ts src/tests/unit/lib/orderRoute.test.ts src/tests/unit/lib/tripRouteCache.test.ts src/tests/unit/lib/riderLocationWrite.test.ts src/tests/unit/actions/riderActions.test.ts src/tests/unit/actions/trackActions-rider-location.test.ts src/tests/unit/actions/trackActions.test.ts
```
Expected: all PASS. This chain proves the user constraint end-to-end at unit level:

| Link | Suite | What it proves |
|---|---|---|
| Store | `orderActions.test.ts` (Task 2) | `route_polyline` written at order creation |
| No 2nd call | `orderRoute.test.ts:47` | `ensureOrderRoutePolyline` returns stored polyline **without** calling Google |
| Fallback safety | `orderRoute.test.ts:58`, proximity test (Task 1) | orders without a stored polyline still get one at dispatch |
| ETA from polyline | `riderLocationWrite.test.ts` | `recordRiderLocation` computes live ETA along the stored route; straight-line fallback still works |
| Wiring at trip start | `riderActions.test.ts:1307,1345` | `startRiding` still awaits `ensureOrderRoutePolyline` + calls `recordRiderLocation` |
| Tracking-page data | `trackActions.test.ts`, `trackActions-rider-location.test.ts` | page payload still selects `route_polyline`, `latest_lat`, `latest_lng` |

- [x] **Step 2: Run the regression tiers (elevated to Tier 3 — tracker is a hard gate)**

Run: `npm run lint && npm run test && npm run build`
Expected: all exit 0, full unit suite green (AGENTS.md Tier 3).

Run: `npm run test:e2e:smoke`
Expected: 6 specs / 15 tests pass — critically `owner-rider-smoke.spec.ts` (owner dispatch → rider flow) and `cod-happy-path.spec.ts` (checkout, where the store runs). If E2E infra (DB/browser) is unavailable in the session, record `not-run` with the reason — do NOT mark this task complete without either a pass or an explicit deferral noted in evidence.

- [x] **Step 3: Live end-to-end check (rider dot on tracking page)**

With `npm run dev` running and the existing sim tooling:

1. Place a fresh order (checkout with a real pin drop).
2. Confirm the row (SQL):
```sql
select id,
       route_polyline is not null as has_polyline,
       route_fetched_at,
       order_status
from public.orders
order by created_at desc
limit 1;
```
Expected: `has_polyline = true`, **`route_fetched_at = NULL`** (handoff acceptance), status `created`/`confirmed`.
3. Dispatch + start the trip (owner dispatch → rider `startRiding`), run `node scripts/live_trip_watch.mjs` while watching `/track/order/<id>`.
4. Expected: rider marker moves (writes via `record_rider_location`), route line renders from the stored polyline, ETA re-polls; and the DB shows `route_fetched_at` **still NULL** — i.e., trip start performed **zero** Google route calls.
5. Optional negative check: temporarily unset `GOOGLE_MAPS_API_KEY` and dispatch a *pre-fix* order (null `route_polyline`) → dispatch logs the non-fatal warn and the tracker falls back to a straight line (proves fallback path intact).

- [x] **Step 4: Record evidence**

Paste the vitest summary line, lint/build exit codes, and the SQL row output into the task summary. Do not claim success without them.

---

### Task 4: Docs + process rule

> **Post-audit note (2026-10-25):** the handoff referenced below was deleted as superseded by this plan. The steps are retained as the historical execution record.

**Files:**
- Modify: `docs/plans/2026-10-15-google-route-redundancy-handoff.md:3`
- Modify: `AGENTS.md` (Safety Rules section)

- [x] **Step 1: Mark the handoff resolved** (original handoff was restored verbatim per user request — only update its status line, change nothing else)

In `docs/plans/2026-10-15-google-route-redundancy-handoff.md`, replace line 3:

```
Status: **research done, plan NOT approved yet — next session plans with Context7, no assumptions.**
```
with:
```
Status: **superseded by `docs/plans/2026-10-15-google-route-redundancy-plan.md` — all open TODOs resolved there (doc research via tavily; Context7 has no Routes API v2 index).**
```

- [x] **Step 2: Add the billable-call process rule to `AGENTS.md`**

Append to the **Safety Rules** section:

```markdown
- Before adding ANY billable external API call: grep the codebase for an
  existing call to the same endpoint (and check recent commits) — reuse it,
  widen its field mask, or cache its result instead of adding a duplicate.
  If a new call is genuinely unavoidable, justify why reuse is impossible.
```

- [x] **Step 3: Commit**

```bash
git add docs/plans/2026-10-15-google-route-redundancy-handoff.md AGENTS.md
git commit -m "docs: close route-redundancy handoff; add billable-call reuse rule"
```

---

## Acceptance Matrix

| # | Criterion | Proof |
|---|---|---|
| A1 | Fresh order issues **1** Compute Routes call (checkout, now with polyline); trip start/dispatch issues **0** | Task 1 field-mask test; Task 2 store test; `orderRoute.test.ts:47` early-return |
| A2 | Fresh order row: `route_polyline` set, `route_fetched_at IS NULL` | Task 2 test + Task 3 SQL output |
| A3 | Pre-fix / proximity / store-failure orders still get a route at dispatch | `orderRoute.test.ts:58`; Task 1 proximity test; `orderRoute.test.ts:73-125` (Google-fail, store-fail cases) |
| A4 — **user constraint** | Rider location keeps updating on the tracking page (marker + route line + live ETA) | Task 3 chain table + live dot check (Step 3) |
| A5 | No regressions | Tier 2: `npm run lint && npm run build` + full touched-suite run (Task 3) |
| A6 | Cost: 2 → 1 Google route calls per trip; no SKU change (Essentials) | Cost table + Research Appendix #1–2 |
| A7 | No migration, no RPC rewrite, no razorpay/auth changes | `git diff --name-only` shows only the files in File Structure |

## Non-Goals

- `getGoogleMapsTripRouteData` (combine/dispatch path), matrix calls, `fetchRoutePolyline` fallback, map JS load counts — untouched.
- `quoteDeliveryFee`/`quoteOrder` responses — polyline deliberately not returned to the client (payload size; no consumer).
- Re-estimating ETA live from Google — still one-time ETA per `.planning/ETA-SPEC.md`.

## Self-Review (plan quality gate)

1. **Spec coverage vs handoff TODOs:** field-mask cost verified (Appendix #1–2) ✓ · `RouteData` + all consumers enumerated (table) ✓ · exact insert site decided (D2, Task 2 Step 3b) ✓ · proximity fallback decided (D4) ✓ · quoteDeliveryFee decided (D1/Non-Goals) ✓ · cost table ✓ · process rule (Task 4) ✓ · **user constraint** woven through Global Constraints + Task 3 + A4 ✓.
2. **Placeholder scan:** no TBD/TODO/"handle edge cases" — every code step has literal code, every run step has literal command + expected output.
3. **Type consistency:** `polyline` (optional) on `RouteData` ↔ `routePolyline: string | null` on `ComputedOrderPricing` ↔ `pricing.routePolyline` in `createOrder` ↔ `{ route_polyline }` DB column — all names checked against source. `fetchLegRouteCached` return type widened identically at all three signature sites.
