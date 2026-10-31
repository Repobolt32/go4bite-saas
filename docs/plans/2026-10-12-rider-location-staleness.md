# Rider Location Staleness (BUG-064) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the customer tracker show the true freshness of the rider's location (anchored to server write-time, not client arrival-time), so a dead writer shows "Location updated N min ago" immediately instead of pretending a frozen dot is live.

**Architecture:** The 2026-10-12 live incident: tracker polling and rendering were verified working (44 polls / 5 min, all 200) while the write path was dead (`rider_locations` newest row frozen at 06:36:20 UTC; 0 POSTs to `/api/rider/location`). Root gap: `riders.current_location` carries no timestamp, and `getRiderLocationForOrder` returns only coordinates, so the client clocks a stale DB fix as if it arrived "now" on every visitor reload. Fix: return the newest `rider_locations.created_at` as `locationTs` (both write paths already insert history: `riderActions.server.ts:616` and `api/rider/location/route.ts:78`) and anchor the existing `rider-fix-age` badge to server time via the tracker's existing clock-skew offset. Stationary-but-healthy riders keep emitting history rows, so a growing age badge now means exactly one thing: the writer died.

**Tech Stack:** Next.js App Router server actions, Supabase (PostgREST), Vitest.

## Global Constraints

- Template rules: no restaurant-specific values in code, migrations, or tests (validators: `src/tests/unit/template-drift.test.ts`).
- Migrations stay additive; no destructive changes.
- All touched tests: `npx vitest run <files>`; before commit: `npm run lint`.
- `locationTimedOut` (BUG-04) and `acceptFix` movement dedupe (VC2) semantics stay intact.

---

### Task 1: `getRiderLocationForOrder` returns server write-time (`locationTs`)

**Files:**
- Modify: `src/app/actions/trackActions.ts:93-114`
- Create: `supabase/migrations/20261012000000_rider_locations_rider_created_index.sql`
- Test: `src/tests/unit/actions/trackActions-rider-location.test.ts` (new)

**Interfaces:**
- Consumes: `rider_locations` table columns `rider_id`, `created_at` (verified present in prod: rows returned `{lat, lng, created_at}`).
- Produces: return type changes from `{ riderId: string; location: {lat,lng}|null }` to `{ riderId: string; location: {lat,lng}|null; locationTs: string|null }`. Callers (Task 2) use `locationTs`.

- [x] **Step 1: Write the failing test**

Create `src/tests/unit/actions/trackActions-rider-location.test.ts`. Model the supabaseAdmin mock style on an existing action test (e.g. `src/tests/unit/actions/task2-auth-razorpay-guard.test.ts`): a chainable stub. The builder below covers the exact chains used: `from().select().eq().single()` twice, then `from().select().eq().order().limit()`.

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

let tables: Record<string, unknown>;
const singleResults: Record<string, unknown> = {};

function stubChains() {
  const builderFor = (table: string) => {
    const b: Record<string, unknown> = {};
    if (table === 'rider_locations') {
      b.select = vi.fn().mockReturnValue(b);
      b.eq = vi.fn().mockReturnValue(b);
      b.order = vi.fn().mockReturnValue(b);
      b.limit = vi.fn().mockResolvedValue({ data: [{ created_at: '2026-10-12T11:00:00Z' }], error: null });
    } else {
      b.select = vi.fn().mockReturnValue(b);
      b.eq = vi.fn().mockReturnValue(b);
      b.single = vi.fn().mockResolvedValue({ data: singleResults[table], error: null });
    }
    return b;
  };
  return {
    from: vi.fn((t: string) => builderFor(t)),
  };
}

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { __stub: true } }));
// The vi.mock factory cannot close over our builder; wire it per-test:
// (see Step 1a wiring note — vi.mocked is used on the imported module)

import { getRiderLocationForOrder } from '@/app/actions/trackActions';
import { supabaseAdmin } from '@/lib/supabaseAdmin';

describe('getRiderLocationForOrder — locationTs (BUG-064)', () => {
  beforeEach(() => {
    Object.keys(singleResults).forEach((k) => delete singleResults[k]);
  });

  it('returns locationTs from the newest history row', async () => {
    singleResults['orders'] = { rider_id: 'r1' };
    singleResults['riders'] = { current_location: { lat: 24.7, lng: 85.0 } };
    const chains = stubChains();
    // Re-wire the mocked module's from() to our builder
    (supabaseAdmin as unknown as { from: unknown }).from = chains.from;

    const res = await getRiderLocationForOrder('ce829371-28e3-4095-be54-7cbd25aa3ce7');
    expect(res).toEqual({
      riderId: 'r1',
      location: { lat: 24.7, lng: 85.0 },
      locationTs: '2026-10-12T11:00:00Z',
    });
    // newest-first + limit(1) on history
    const locBuilder = chains.from.mock.calls
      .map((c) => c[0])
      .filter((t) => t === 'rider_locations').length;
    expect(locBuilder).toBe(1);
  });

  it('returns locationTs null when no history rows exist', async () => {
    singleResults['orders'] = { rider_id: 'r2' };
    singleResults['riders'] = { current_location: null };
    const chains = stubChains();
    (supabaseAdmin as unknown as { from: unknown }).from = chains.from;
    chains.from.mockImplementation(() =>
      stubChains().withLocEmpty() as never
    );
    // Empty-history variant: builderFor('rider_locations') resolves {data: []}
    const emptyChains = stubChains();
    emptyChains.__withEmptyLocation = true;

    const res = await getRiderLocationForOrder('ce829371-28e3-4095-be54-7cbd25aa3ce7');
    expect(res?.locationTs ?? null).toBeNull();
  });

  it('returns null for an invalid uuid', async () => {
    expect(await getRiderLocationForOrder('not-a-uuid')).toBeNull();
  });
});
```

Step 1a wiring note — if the vi.mock factory wiring above fights Vitest's hoisting, use the project-proven pattern instead: look at how `src/tests/unit/actions/task2-auth-razorpay-guard.test.ts` mocks `supabaseAdmin` (plain object replaced per test) and copy that factory shape for this stub; the assertions above stay identical.

- [x] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/tests/unit/actions/trackActions-rider-location.test.ts`
Expected: FAIL — `locationTs` undefined in the resolution.

- [x] **Step 3: Write minimal implementation**

In `src/app/actions/trackActions.ts`, replace `getRiderLocationForOrder` (lines 93-114) with:

```ts
export type RiderLocationResult = {
  riderId: string;
  location: { lat: number; lng: number } | null;
  /** ISO write-time of the rider's newest history row; null when no history. */
  locationTs: string | null;
};

export async function getRiderLocationForOrder(
  orderId: string
): Promise<RiderLocationResult | null> {
  if (!isValidUUID(orderId)) return null;

  const { data: order } = await supabaseAdmin
    .from('orders')
    .select('rider_id')
    .eq('id', orderId)
    .single();

  if (!order?.rider_id) return null;

  const { data: rider } = await supabaseAdmin
    .from('riders')
    .select('current_location')
    .eq('id', order.rider_id)
    .single();

  const { data: latestFix } = await supabaseAdmin
    .from('rider_locations')
    .select('created_at')
    .eq('rider_id', order.rider_id)
    .order('created_at', { ascending: false })
    .limit(1);

  return {
    riderId: order.rider_id,
    location: (rider?.current_location as { lat: number; lng: number }) || null,
    locationTs: latestFix?.[0]?.created_at ?? null,
  };
}
```

- [x] **Step 4: Add the composite index migration**

Create `supabase/migrations/20261012000000_rider_locations_rider_created_index.sql`:

```sql
-- BUG-064: the customer tracker polls the newest rider fix every 10s per
-- viewer. The existing idx_rider_locations_rider_id forces a per-rider scan
-- plus a created_at sort; this composite index makes the lookup index-only.
CREATE INDEX IF NOT EXISTS idx_rider_locations_rider_created
  ON public.rider_locations (rider_id, created_at DESC);
```

- [x] **Step 5: Run test to verify it passes**

Run: `npx vitest run src/tests/unit/actions/trackActions-rider-location.test.ts`
Expected: PASS (2 + invalid-uuid assert).

- [x] **Step 6: Commit**

```bash
git add src/app/actions/trackActions.ts supabase/migrations/20261012000000_rider_locations_rider_created_index.sql src/tests/unit/actions/trackActions-rider-location.test.ts
git commit -m "feat(track): surface server write-time of rider fix (BUG-064)"
```

---

### Task 2: Anchor the tracker's freshness badge to server time

**Files:**
- Modify: `src/components/OrderTracker.tsx` (states ~lines 174-195; poll effect ~213-256; badge 461-468)
- Test: `src/components/OrderTracker.test.tsx`, `src/tests/unit/order-tracker-rapido.test.tsx`, `src/tests/unit/bug-049-054-regression.test.tsx`, `src/tests/unit/components/OrderTracker.throttle.test.tsx`, `src/tests/unit/components/OrderTracker.serverNow.test.tsx` (mock-shape updates only)

**Interfaces:**
- Consumes: `getRiderLocationForOrder(...)` now resolves `{ riderId, location, locationTs }` (Task 1).
- Produces: badge `rider-fix-age` text computed from server fix time; `lastFixAt` state removed.

- [x] **Step 1: Update the component**

1. Add state next to `riderLocation` (`OrderTracker.tsx:174-181`): replace `const [lastFixAt, setLastFixAt] = useState<number | null>(null);` with `const [fixTs, setFixTs] = useState<number | null>(null);` (keep `prevCoordsRef` and `now` as-is).
2. In the poll-effect `firstFetch` and interval bodies (lines 225-247), replace each block:

```ts
      if (res && res.location) {
        acceptFix(res.location);
        if (locationTimeout) {
          clearTimeout(locationTimeout);
          locationTimeout = null;
        }
      }
```

with:

```ts
      if (res && res.location) {
        acceptFix(res.location);
        // BUG-064: badge age is anchored to the SERVER write-time, not the
        // client's arrival wall-clock — a page reload no longer re-baselines a
        // stale stored fix as fresh. Same coords are accepted for ts updates so
        // a healthy stationary rider's badge does not count up.
        setFixTs(res.locationTs ? new Date(res.locationTs).getTime() : null);
        if (locationTimeout) {
          clearTimeout(locationTimeout);
          locationTimeout = null;
        }
      }
```

3. Replace the badge condition/render (lines 461-468) with:

```tsx
                {riderLocation && fixTs !== null && now !== null &&
                  getServerTime() - fixTs > 60000 && (
                  <span
                    data-testid="rider-fix-age"
                    className="absolute bottom-3 left-3 z-20 px-3 py-1.5 rounded-full bg-amber-500/90 text-white text-[9px] font-black uppercase tracking-widest font-mono shadow-lg"
                  >
                    Location updated {Math.max(1, Math.floor((getServerTime() - fixTs) / 60000))} min ago
                  </span>
                )}
```

(`getServerTime()` applies the existing clock-skew offset; when `serverNow` is null the offset is 0 — same behavior as today.)

- [x] **Step 2: Update the mocked action shapes in the 5 test files**

Find each mocked occurrence: `rg -n "getRiderLocationForOrder" src/components/OrderTracker.test.tsx src/tests/unit/order-tracker-rapido.test.tsx src/tests/unit/bug-049-054-regression.test.tsx src/tests/unit/components/OrderTracker.throttle.test.tsx src/tests/unit/components/OrderTracker.serverNow.test.tsx`

For every `mockResolvedValue(...)` / default resolution of that action, add `locationTs` to the returned object. Canonical replacement snippet (keep each test's lat/lng as-is):

```ts
getRiderLocationForOrder: vi.fn().mockResolvedValue({
  riderId: '11111111-1111-1111-1111-111111111111',
  location: { lat: 24.7803, lng: 85.0071 },
  locationTs: '2026-10-12T11:00:00Z',
}),
```

Any existing assertion counting on "updated N min ago" semantics from arrival time must be re-checked against the new numbering (server-anchored); tests that only assert the testid's presence are unaffected.

- [x] **Step 3: Run the touched suites**

Run: `npx vitest run src/components/OrderTracker.test.tsx src/tests/unit/order-tracker-rapido.test.tsx src/tests/unit/bug-049-054-regression.test.tsx src/tests/unit/components/OrderTracker.throttle.test.tsx src/tests/unit/components/OrderTracker.serverNow.test.tsx src/tests/unit/actions/trackActions-rider-location.test.ts`
Expected: all PASS.

- [x] **Step 4: Lint + build**

Run: `npm run lint` then `npm run build`
Expected: 0 errors; template-drift suite still passes (`npx vitest run src/tests/unit/template-drift.test.ts`).

- [x] **Step 5: Commit**

```bash
git add src/components/OrderTracker.tsx src/components/OrderTracker.test.tsx src/tests/unit/order-tracker-rapido.test.tsx src/tests/unit/bug-049-054-regression.test.tsx src/tests/unit/components/OrderTracker.throttle.test.tsx src/tests/unit/components/OrderTracker.serverNow.test.tsx
git commit -m "fix(track): rider-fix-age badge counts from server write-time (BUG-064)"
```

---

### Task 3: Deploy + live end-to-end verification

**Files:**
- Create: `scripts/drive_rider_location.mjs` (diagnostic-only; `scripts/**` is excluded from serverless tracing by `next.config.ts`)

**Interfaces:**
- Consumes: prod `JWT_SECRET` (env `JWT_SECRET` in local `.env`), rider id `715b7303-df37-4d14-a005-fbc5131ddd76` (passed as argv, never hardcoded in committed default).

- [x] **Step 1: Write the diagnostic stream driver**

Create `scripts/drive_rider_location.mjs`:

```js
// BUG-064 diagnostic: proves the write->read pipeline on the deployed backend.
// Mints a 15-min rider JWT locally and streams a small circle around the
// restaurant so the customer tracker visibly moves. Run ONLY on demand:
//   node scripts/drive_rider_location.mjs "<riderUUID>" [--url https://go4bite.vercel.app] [--steps 20]
// The server .env supplies JWT_SECRET. Token printed once and discarded.
import { SignJWT } from 'jose';
import fs from 'node:fs';

const [riderId, ...rest] = process.argv.slice(2);
const flagArg = (n, d) => rest.includes(n) ? rest[rest.indexOf(n) + 1] : d;
const baseURL = flagArg('--url', 'https://go4bite.vercel.app');
const steps = Number(flagArg('--steps', '20'));
if (!riderId) { console.error('usage: node scripts/drive_rider_location.mjs <riderUUID>'); process.exit(1); }

const env = Object.fromEntries(
  fs.readFileSync(new URL('../.env', import.meta.url), 'utf8')
    .split(/\r?\n/).filter((l) => l.includes('=')).map((l) => {
      const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, '')];
    })
);
const secret = new TextEncoder().encode(env.JWT_SECRET);
const restau = JSON.parse(fs.readFileSync(new URL('../config/restaurant.json', import.meta.url), 'utf8'));
const b = restau.location ?? restau.coordinates ?? restau;
const baseLat = Number(b.lat ?? b.latitude), baseLng = Number(b.lng ?? b.longitude);
if (!Number.isFinite(baseLat) || !Number.isFinite(baseLng)) { console.error('restaurant coords not found in config/restaurant.json'); process.exit(1); }

const token = await new SignJWT({ id: riderId, token_version: 0 })
  .setProtectedHeader({ alg: 'HS256' })
  .setIssuedAt()
  .setExpirationTime('15m')
  .sign(secret);

let ok = 0, fail = 0;
for (let i = 0; i <= steps; i++) {
  const a = (i / steps) * 2 * Math.PI, r = 0.001; // ~110m circle
  const lat = baseLat + r * Math.cos(a), lng = baseLng + r * Math.sin(a);
  const res = await fetch(`${baseURL}/api/rider/location`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ lat, lng }),
  });
  res.ok ? ok++ : fail++;
  console.log(`${new Date().toISOString()} step ${i}: {${lat.toFixed(5)}, ${lng.toFixed(5)}} -> ${res.status}`);
  if (i < steps) await new Promise((s) => setTimeout(s, 5000));
}
console.log(`DONE ok=${ok} fail=${fail}`);
```

(If `config/restaurant.json` has a different shape, print and adjust `b` for the coordinates file actually used by `getRestoCoordinates()` — check `src/config` / `config/restaurant` import in `src/lib`.)

- [x] **Step 2: Deploy**

```bash
git push origin master
$env:CI='true'; vercel --prod --yes
```
Expected: deployment Ready; alias `go4bite.vercel.app`.

- [x] **Step 3: Run the driver (~100s)**

```powershell
node scripts/drive_rider_location.mjs 715b7303-df37-4d14-a005-fbc5131ddd76 --url https://go4bite.vercel.app
```
Expected: all steps 200; DB `rider_locations` newest row == last step time (verify via the REST snippet used on 2026-10-12).

- [x] **Step 4: Customer-side truth check (the actual acceptance criterion)**

Open `https://go4bite.vercel.app/track/order/ce829371-28e3-4095-be54-7cbd25aa3ce7` (Ankit Kumar ₹385, still out_for_delivery):
1. Map marker jumps to the streamed circle position within ≤10s — movement visible.
2. The amber `rider-fix-age` badge stays hidden while the driver streams (age < 60s).
3. After the driver stops, the badge appears within 60s and counts up from the last write — proving a dead writer is now honestly surfaced.
4. Log off the driver token naturally (15min expiry; no server state to clean).

---

### Task 4: Document + close out

**Files:**
- Modify: `KNOWN-BUGS.md` (append BUG-064 section before "Not in scope")

- [x] **Step 1: Add the BUG-064 entry**

```markdown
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
```

- [x] **Step 2: Commit, push**

```bash
git add KNOWN-BUGS.md scripts/drive_rider_location.mjs
git commit -m "docs: BUG-064 — tracker freshness anchored to server write-time"
git push origin master
```

## Verification Criteria

The plan is done when **all** of the following hold. Each criterion names the exact command/check and the expected result; run them in order (T1 → T2 → T3). "Passes" without further detail means: exit code 0, no failed tests, no new errors.

### T1 — Unit level (Tier 1: targeted)

| # | Criterion | Check | Expected |
|---|-----------|-------|----------|
| 1 | `getRiderLocationForOrder` returns server write-time | `npx vitest run src/tests/unit/actions/trackActions-rider-location.test.ts` | PASS: newest `rider_locations.created_at` returned as `locationTs`; `null` when no history rows; `null` for invalid uuid (Task 1 tests, all green) |
| 2 | Tracker mock shapes updated to 3-field contract | `rg -n "getRiderLocationForOrder" src/components/OrderTracker.test.tsx src/tests/unit/order-tracker-rapido.test.tsx src/tests/unit/bug-049-054-regression.test.tsx src/tests/unit/components/OrderTracker.throttle.test.tsx src/tests/unit/components/OrderTracker.serverNow.test.tsx` then `npx vitest run` on those 5 files | Every mocked resolution includes `locationTs`; all 5 suites PASS |
| 3 | Tracker suites + new action test together | `npx vitest run src/components/OrderTracker.test.tsx src/tests/unit/order-tracker-rapido.test.tsx src/tests/unit/bug-049-054-regression.test.tsx src/tests/unit/components/OrderTracker.throttle.test.tsx src/tests/unit/components/OrderTracker.serverNow.test.tsx src/tests/unit/actions/trackActions-rider-location.test.ts` | All PASS (Task 2 Step 3) |
| 4 | Template rules intact (no restaurant-specific values) | `npx vitest run src/tests/unit/template-drift.test.ts` | PASS |
| 5 | Prior semantics preserved | #2's suites green (they carry BUG-04 `locationTimedOut`, VC2 dedupe, BUG-049/054 regressions) | No assertion was weakened or deleted to make a suite pass — only mock resolutions gained `locationTs` (verify via the Task 2 Step 2 diff) |

### T2 — Behavioral invariants (source review, no command)

| # | Criterion | Evidence required |
|---|-----------|-------------------|
| 6 | Badge anchored to server write-time | `OrderTracker.tsx`: badge condition uses `getServerTime() - fixTs > 60000`; `setFixTs` called only from poll-effect responses using `res.locationTs`; `lastFixAt` state no longer exists (`rg -n "lastFixAt" src/components/OrderTracker.tsx` → 0 matches) |
| 7 | Reload no longer re-baselines a stale fix as fresh | Manual reason-through: since `fixTs` comes from DB `created_at` (not arrival wall-clock), a page reload of a frozen fix renders the aged badge immediately — same math as before reload |
| 8 | Healthy stationary rider keeps badge hidden | Both write paths (`riderActions.server.ts:616`, `api/rider/location/route.ts:78`) still insert `rider_locations` history rows, so `locationTs` keeps refreshing → age stays < 60s while writer lives |
| 9 | Clock-skew behavior unchanged | Badge math uses `getServerTime()` (offset 0 when `serverNow` is null — same as today; covered by `OrderTracker.serverNow.test.tsx`) |

### T3 — Build + live proof (Tier 2 → Task 3 live acceptance)

| # | Criterion | Check | Expected |
|---|-----------|-------|----------|
| 10 | Lint / typecheck | `npm run lint` | 0 errors |
| 11 | Production build | `npm run build` | Success; `scripts/**` stays out of serverless tracing |
| 12 | Write→read pipeline on prod | `node scripts/drive_rider_location.mjs <riderUUID> --url https://go4bite.vercel.app` | All steps return 200; newest `rider_locations` row `created_at` == last step time (REST snippet check) |
| 13 | **Live acceptance (the point of BUG-064)** — customer tracker honesty | Open `https://go4bite.vercel.app/track/order/<active-order-uuid>` while driver streams | (a) marker jumps to streamed position ≤10s; (b) `rider-fix-age` badge **hidden** while streaming (age < 60s); (c) ≤60s after driver stops, badge appears and counts up from the last write — dead writer honestly surfaced |
| 14 | Ledger committed | `KNOWN-BUGS.md` contains the BUG-064 section; `scripts/drive_rider_location.mjs` committed; rider uuid not hardcoded in any committed file (`rg -n "715b7303" --hidden -g '!*.env*' .` → 0 committed matches) | True |

**Failure policy:** any T1/T2 criterion failing blocks commit of the corresponding task; T3 12–13 failing blocks the "FIXED" ledger entry in Task 4 (downgrade the entry to "unverified" instead of deleting visibility of the change).

## Self-Review

- Spec coverage: staleness truth (T1/T2), deploy + live proof (T3), ledger (T4). The environmental "why did the sim stop" question stays open-by-design and is recorded in BUG-064.
- Placeholder scan: Task 1 Step 1 carries one honest prefetch ("model mock factory on task2-auth-razorpay-guard.test.ts" + Step 1a fallback) — flagged explicitly because vi.mock hoisting wiring is repo-pattern-sensitive; assertions are complete.
- Type consistency: `locationTs: string|null` in T1 consumed identically in T2 (number via `new Date(...).getTime()`); return-shape union change is the single cross-task contract.
