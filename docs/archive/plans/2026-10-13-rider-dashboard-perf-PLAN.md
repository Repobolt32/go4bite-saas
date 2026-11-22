# Rider Dashboard Perf Plan — "only what changes, changes"

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rider dashboard stops re-asking the server for everything every 10s; screens render instantly from a per-session cache instead of a blank gate.

**Architecture:** One combined server action (`getRiderDashboardData`) replaces 3 parallel actions per poll (14 DB queries/poll → ~5). History fetches on-demand only when its tab is visible. A `sessionStorage` cache hydrates the last-known screen instantly on mount; a skeleton replaces the `return null` blank gate.

**Tech Stack:** Next.js 16 App Router, Server Actions, Vitest + Testing Library, Supabase.

## Global Constraints

- TypeScript strict, no `any`. Server Actions return `{ success, ... , error? }`.
- No restaurant-specific values in code (TEMPLATE-DRIFT gates).
- Rider JWT stays ONLY in the httpOnly cookie + React memory. **Never** persist the token (or a cached rider object containing it) into `sessionStorage`/`localStorage` — cached rider is `{ id, name, phone }` only, token stays `''` until `getRiderSession()` answers.
- Auth-expiry semantics preserved (VC6): only definitive expiries count, streak of 3 → logout; network throws never count.
- Existing action signatures (`getRiderStats`, `getRiderActiveOrders`, `getRider24HHistory`) keep identical external behavior — the barrel `riderActions.ts` re-exports everything (`export *`), so no barrel edit is needed for new exports.
- Verification per task: `npx vitest run <files>` (use `--pool=forks --no-file-parallelism` for the page test); final tier-3: `npm run lint && npm run test && npm run build`.

## Baseline refs (current code)

- `src/app/rider/dashboard/page.tsx` — refreshData fetches stats+orders+history (171-208); 10s poll (238-244); resume re-sync (247-269); manual refresh (271-274); logout (276-294); blank gate `if (!rider) return null` (367); History tab triggers full refreshData (442-446).
- `src/app/actions/riderActions.server.ts` — `getRiderStats` (652-770): auth → `verifyRiderExists` (37-42 = extra riders DB query) → 3 data queries; `getRiderActiveOrders` (772-798): auth → `verifyRiderExists` → 1 query; `getRider24HHistory` (1140-1170).
- `src/lib/auth.ts` — `verifyRiderToken` (63-97) already checks `token_version` AND `is_active` in DB (one riders query).
- Per 10s poll today: 3 actions × (verifyRiderToken 1 DB + verifyRiderExists up to 2 DB + data 3-4 DB) ≈ **14 DB queries**.

## File map

| File | Change |
|---|---|
| `src/app/actions/riderActions.server.ts` | Extract `computeRiderStats`/`fetchActiveOrders` internals; add `getRiderDashboardData` |
| `src/lib/riderDashCache.ts` | NEW — sessionStorage read/write/clear helpers + TTL |
| `src/app/rider/dashboard/page.tsx` | Poll uses combined action; history on-demand; cache hydrate; skeleton |
| `src/tests/unit/actions/riderDashboardActions.test.ts` | NEW — combined action unit tests |
| `src/app/rider/dashboard/page.test.tsx` | Update VC6/VC7 mocks to combined action; add cache/skeleton/history-guard tests |

---

### Task 1: `getRiderDashboardData` server action (+ internal extraction)

**Files:**
- Modify: `src/app/actions/riderActions.server.ts` (extract lines 682-769 → `computeRiderStats`; extract 785-797 → `fetchActiveOrders`; add combined action)
- Test: `src/tests/unit/actions/riderDashboardActions.test.ts` (new)

**Interfaces:**
- Produces: `getRiderDashboardData(sessionToken: string, riderId: string): Promise<{ success: boolean; stats?: RiderStats; activeOrders?: Record<string, unknown>[]; authExpired?: boolean; error?: string }>` (auto-exported by the barrel)
- Produces: module-private `computeRiderStats(riderId: string)` (exact body of current getRiderStats post-auth, lines 682-769) and `fetchActiveOrders(riderId: string): Promise<Record<string, unknown>[]>` (returns `[]` on query error, like current 793-796)

- [ ] **Step 1: Write failing test** — `src/tests/unit/actions/riderDashboardActions.test.ts`:

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ verifyRiderToken: vi.fn() }));

vi.mock('@/lib/auth', () => ({
  verifyRiderToken: mocks.verifyRiderToken,
  verifyRiderSession: vi.fn(),
  signRiderSession: vi.fn(),
  refreshRiderToken: vi.fn(),
  verifyAdminSession: vi.fn(),
}));

function chainable(result: unknown) {
  const p = Promise.resolve(result) as unknown as Record<string, unknown> & Promise<unknown>;
  const proxy = new Proxy(() => proxy, {
    get: (_t, prop) => {
      if (prop === 'then' || prop === 'catch') return p[prop].bind(result);
      return proxy;
    },
  });
  return proxy;
}

const fromMock = vi.fn();
vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: fromMock } }));
vi.mock('@/lib/logger', () => ({ logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const RIDER = '00000000-0000-0000-0000-000000000001';
const statsRow = { data: { total_deliveries: 50, total_earnings: 30000 } };

function installDb() {
  fromMock.mockReset();
  fromMock.mockImplementation((table: string) => {
    if (table === 'riders') return chainable(statsRow);
    return chainable({ data: [], count: 0 }); // orders tables: agg/count/active
  });
}

describe('getRiderDashboardData', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installDb();
    mocks.verifyRiderToken.mockResolvedValue({ success: true, session: { id: RIDER, name: 'A', phone: '9' } });
  });

  it('verifies once and returns stats + activeOrders in one call', async () => {
    const { getRiderDashboardData } = await import('@/app/actions/riderActions.server');
    const res = await getRiderDashboardData('tok', RIDER);
    expect(res.success).toBe(true);
    expect(res.authExpired).toBe(false);
    expect(res.stats?.totalDeliveries).toBe(50);
    expect(res.activeOrders).toEqual([]);
    expect(mocks.verifyRiderToken).toHaveBeenCalledTimes(1);
    expect(fromMock).toHaveBeenCalledTimes(4); // riders totals + count + agg + active orders
  });

  it('auth failure → definitive authExpired, no data queries', async () => {
    mocks.verifyRiderToken.mockResolvedValue({ success: false, error: 'Unauthorized' });
    const { getRiderDashboardData } = await import('@/app/actions/riderActions.server');
    const res = await getRiderDashboardData('tok', RIDER);
    expect(res).toEqual({ success: false, authExpired: true });
    expect(fromMock).not.toHaveBeenCalled();
  });

  it('token/other-rider mismatch or bad uuid → authExpired', async () => {
    mocks.verifyRiderToken.mockResolvedValue({ success: true, session: { id: 'other', name: '', phone: '' } });
    const { getRiderDashboardData } = await import('@/app/actions/riderActions.server');
    expect(await getRiderDashboardData('tok', RIDER)).toEqual({ success: false, authExpired: true });
    expect(await getRiderDashboardData('tok', 'not-a-uuid')).toEqual({ success: false, authExpired: true });
  });

  it('orders query error → success with empty activeOrders (not a crash)', async () => {
    fromMock.mockImplementation((table: string) => chainable(table === 'riders' ? statsRow : { data: null, count: 0 }));
    const { getRiderDashboardData } = await import('@/app/actions/riderActions.server');
    const res = await getRiderDashboardData('tok', RIDER);
    expect(res.success).toBe(true);
    expect(res.activeOrders).toEqual([]);
  });
});
```

- [ ] **Step 2: Run → expect FAIL** (`npx vitest run src/tests/unit/actions/riderDashboardActions.test.ts --pool=forks --no-file-parallelism`): import fails — `getRiderDashboardData` not exported.

- [ ] **Step 3: Implement** in `riderActions.server.ts`:

(a) In `getRiderStats`, replace lines 682-769 body with `return computeRiderStats(riderId);` and add the extracted function holding exactly that body:

```ts
/** Post-auth stats computation (extracted so getRiderDashboardData can reuse it). */
async function computeRiderStats(riderId: string) {
  // ... exact body of current getRiderStats lines 682-769 (IST boundary, count,
  // agg, batch alignment loop, nightly bonus, calculateBonusProgress return) ...
}
```

(b) In `getRiderActiveOrders`, replace lines 785-797 with `return { data: await fetchActiveOrders(riderId) };` and add:

```ts
async function fetchActiveOrders(riderId: string): Promise<Record<string, unknown>[]> {
  const { data, error } = await supabaseAdmin
    .from('orders')
    .select('*')
    .eq('rider_id', riderId)
    .not('order_status', 'in', '("delivered","cancelled")')
    .order('rider_accepted_at', { ascending: true })
    .limit(2);
  if (error) {
    logger.error('Failed to fetch rider active orders:', error);
    return [];
  }
  return data || [];
}
```

(c) Add the combined action after `getRiderActiveOrders`:

```ts
/**
 * One round trip for the dashboard 10s poll: single token verify
 * (verifyRiderToken already enforces token_version + is_active) then both
 * data reads in parallel. Replaces the 3-action poll (14 DB queries → ~5).
 */
export async function getRiderDashboardData(sessionToken: string, riderId: string): Promise<{
  success: boolean;
  stats?: Awaited<ReturnType<typeof computeRiderStats>>;
  activeOrders?: Record<string, unknown>[];
  authExpired?: boolean;
  error?: string;
}> {
  if (!isValidUUID(riderId) || !sessionToken) {
    return { success: false, authExpired: false, error: 'Invalid rider ID or session' };
  }
  const session = await verifyRiderToken(sessionToken);
  if (!session.success || session.session?.id !== riderId) {
    return { success: false, authExpired: true };
  }
  const [stats, activeOrders] = await Promise.all([
    computeRiderStats(riderId),
    fetchActiveOrders(riderId),
  ]);
  return { success: true, stats, activeOrders };
}
```

- [ ] **Step 4: Run → PASS.** Also run existing action/page suites untouched by Task 1: `npx vitest run src/tests/unit/actions src/tests/unit/hooks --pool=forks --no-file-parallelism` (page.test.tsx still uses old actions — unchanged behavior).

- [ ] **Step 5: Commit**

```bash
git add src/app/actions/riderActions.server.ts src/tests/unit/actions/riderDashboardActions.test.ts
git commit -m "perf(rider): single-trip getRiderDashboardData (verify once, read both)"
```

### Task 2: Dashboard poll/resume/refresh use the combined action; history on-demand

**Files:**
- Modify: `src/app/rider/dashboard/page.tsx` (refreshData, poll, handleRefresh, History tab click; import `getRiderDashboardData`)
- Modify: `src/app/rider/dashboard/page.test.tsx` (mock + update VC6/VC7; new guard tests)

**Interfaces:**
- Consumes: `getRiderDashboardData` (Task 1), `getRider24HHistory` (unchanged signature)
- Produces: page-internal `fetchHistory(force?: boolean)` used by Task 4

- [ ] **Step 1: Update tests first (they currently mock the old flow).** In `page.test.tsx`: add `getRiderDashboardData: mocks.getRiderDashboardData` to hoisted mocks + the `vi.mock('@/app/actions/riderActions')` factory + `beforeEach` default `mocks.getRiderDashboardData.mockResolvedValue({ success: true, stats: <same object as getRiderStats>, activeOrders: [] })`. Rewrite:
  - VC6 tests (`page.test.tsx:306-337`): replace `getRiderActiveOrders` mocks with `getRiderDashboardData.mockResolvedValue({ success: false, authExpired: true })` / `mockRejectedValue(new Error('network down'))`.
  - VC7 test (`page.test.tsx:340-364`): freeze with `mocks.getRiderDashboardData.mockReturnValue(pending())` (drop the 3 old pendings).
  - Add new failing tests:

```tsx
it('poll calls getRiderDashboardData, not the 3 separate actions (10s cadence)', async () => {
  vi.useFakeTimers();
  try {
    render(<RiderDashboardPage />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const afterMount = mocks.getRiderDashboardData.mock.calls.length;
    expect(afterMount).toBeGreaterThanOrEqual(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(mocks.getRiderDashboardData.mock.calls.length).toBeGreaterThan(afterMount);
    expect(mocks.getRiderStats).not.toHaveBeenCalled();
    expect(mocks.getRiderActiveOrders).not.toHaveBeenCalled();
    expect(mocks.getRider24HHistory).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); }
});

it('History tab click fetches history only (no full refresh)', async () => {
  render(<RiderDashboardPage />);
  await screen.findByTestId('terminal-view');
  const callsBefore = mocks.getRiderDashboardData.mock.calls.length;
  await act(async () => { fireEvent.click(screen.getByText('History')); });
  expect(mocks.getRider24HHistory).toHaveBeenCalledTimes(1);
  expect(mocks.getRiderDashboardData.mock.calls.length).toBe(callsBefore);
  expect(screen.getByTestId('history-view')).toBeInTheDocument();
});

it('History refetch is guarded within 30s (second click is free)', async () => {
  render(<RiderDashboardPage />);
  await screen.findByTestId('terminal-view');
  await act(async () => { fireEvent.click(screen.getByText('History')); });
  await act(async () => { fireEvent.click(screen.getByText('Terminal')); });
  await act(async () => { fireEvent.click(screen.getByText('History')); });
  expect(mocks.getRider24HHistory).toHaveBeenCalledTimes(1);
});
```

- [ ] **Step 2: Run → new tests FAIL** (`npx vitest run src/app/rider/dashboard/page.test.tsx --pool=forks --no-file-parallelism`): poll still calls old actions; history click still runs refreshData.

- [ ] **Step 3: Implement in `page.tsx`:**

(a) Import: add `getRiderDashboardData` to the `@/app/actions/riderActions` import.

(b) Replace `refreshData` body (lines 171-208) with:

```ts
const refreshData = useCallback(async () => {
  const currentRider = riderRef.current;
  if (!currentRider?.token) return;
  try {
    const res = await getRiderDashboardData(currentRider.token, currentRider.id);
    if (res.authExpired) {
      authExpiryStreak.current += 1;
      logger.warn(`[RiderDashboard] authExpired (${authExpiryStreak.current}/3)`);
      if (authExpiryStreak.current >= 3) handleAuthExpired();
      return;
    }
    authExpiryStreak.current = 0;
    if (res.stats) setStats(res.stats);
    setActiveOrders((res.activeOrders as unknown as ActiveOrder[]) || []);
  } catch (err) {
    logger.error('[RiderDashboard] refreshData transient error (not logging out):', err);
  }
}, [handleAuthExpired]);
```

(`setHistoryLoading` calls leave refreshData — history no longer fetched here.)

(c) Add history loader above the tab bar code:

```ts
const HISTORY_TTL_MS = 30_000;
const historyFetchedAtRef = useRef(0);
const fetchHistory = useCallback(async (force = false) => {
  const current = riderRef.current;
  if (!current?.token) return;
  if (!force && Date.now() - historyFetchedAtRef.current < HISTORY_TTL_MS) return;
  historyFetchedAtRef.current = Date.now();
  setHistoryLoading(true);
  try {
    const res = await getRider24HHistory(current.token, current.id);
    if (res?.success) setHistoryOrders(res.data || []);
  } catch { /* transient — keep last list */ }
  finally { setHistoryLoading(false); }
}, []);
```

(d) History tab button (442-446) becomes:

```tsx
onClick={() => {
  setActiveTab('history');
  fetchHistory();
}}
```

(e) `handleRefresh` (271-274) becomes:

```ts
const handleRefresh = async () => {
  setRefreshing(true);
  try {
    await refreshData();
    if (activeTab === 'history') await fetchHistory(true);
  } finally { setRefreshing(false); }
};
```

- [ ] **Step 4: Run page tests → PASS** (command above). Then `npx vitest run src/tests/unit/actions/riderDashboardActions.test.ts --pool=forks --no-file-parallelism` still PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/rider/dashboard/page.tsx src/app/rider/dashboard/page.test.tsx
git commit -m "perf(rider): 10s poll -> single combined action; history fetched on tab visit only"
```

### Task 3: Instant screen restore (sessionStorage cache) + skeleton instead of blank

**Files:**
- Create: `src/lib/riderDashCache.ts`
- Test: `src/tests/unit/lib/riderDashCache.test.ts`
- Modify: `src/app/rider/dashboard/page.tsx` (hydrate effect, refreshData success write, logout clear, skeleton)
- Modify: `src/app/rider/dashboard/page.test.tsx` (3 new tests)

**Interfaces:**
- Produces: `readDashCache(): { rider: { id: string; name: string; phone: string }; stats: unknown; activeOrders: unknown[]; savedAt: number } | null`, `writeDashCache(c: Omit<...,'savedAt'>): void`, `clearDashCache(): void` (TTL 5 min, all fail-closed on parse/availability)

- [ ] **Step 1: Failing test** `src/tests/unit/lib/riderDashCache.test.ts`:

```ts
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readDashCache, writeDashCache, clearDashCache } from '@/lib/riderDashCache';

const cache = { rider: { id: 'r1', name: 'A', phone: '9' }, stats: { totalDeliveries: 1 }, activeOrders: [] };

describe('riderDashCache', () => {
  beforeEach(() => { sessionStorage.clear(); vi.useRealTimers(); });

  it('round-trips write/read', () => {
    writeDashCache(cache);
    expect(readDashCache()?.rider.id).toBe('r1');
  });

  it('expired (>5min) reads as null', () => {
    vi.useFakeTimers();
    writeDashCache(cache);
    vi.advanceTimersByTime(5 * 60_000 + 1);
    expect(readDashCache()).toBeNull();
  });

  it('corrupt JSON reads as null; clear removes', () => {
    sessionStorage.setItem('rider_dash_cache', '{oops');
    expect(readDashCache()).toBeNull();
    writeDashCache(cache);
    clearDashCache();
    expect(readDashCache()).toBeNull();
  });
});
```

- [ ] **Step 2: Run → FAIL** (`npx vitest run src/tests/unit/lib/riderDashCache.test.ts`): module missing.

- [ ] **Step 3: Implement** `src/lib/riderDashCache.ts`:

```ts
const KEY = 'rider_dash_cache';
const TTL_MS = 5 * 60_000;

export interface RiderDashCache {
  rider: { id: string; name: string; phone: string };
  stats: unknown;
  activeOrders: unknown[];
  savedAt: number;
}

export function readDashCache(): RiderDashCache | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const c = JSON.parse(raw) as RiderDashCache;
    if (!c?.rider?.id || Date.now() - c.savedAt > TTL_MS) return null;
    return c;
  } catch {
    return null;
  }
}

export function writeDashCache(c: Omit<RiderDashCache, 'savedAt'>): void {
  try { sessionStorage.setItem(KEY, JSON.stringify({ ...c, savedAt: Date.now() })); } catch { /* ignore */ }
}

export function clearDashCache(): void {
  try { sessionStorage.removeItem(KEY); } catch { /* ignore */ }
}
```

- [ ] **Step 4: Run → PASS.**

- [ ] **Step 5: Wire into `page.tsx`:**

(a) Import `{ readDashCache, writeDashCache, clearDashCache } from '@/lib/riderDashCache'`.

(b) Hydration effect (122-142): seed from cache BEFORE awaiting the session; still verify authoritatively after:

```ts
(async () => {
  const cached = readDashCache();
  if (cached) {
    setRider({ id: cached.rider.id, name: cached.rider.name, phone: cached.rider.phone, token: '' });
    setStats(cached.stats as RiderStats);
    setActiveOrders((cached.activeOrders as unknown as ActiveOrder[]) || []);
  }
  const result = await getRiderSession();
  if (cancelled) return;
  if (!result.success || !result.rider || !result.token) {
    clearDashCache();
    router.push('/rider/login');
    return;
  }
  setRider({ id: result.rider.id, name: result.rider.name, phone: result.rider.phone, token: result.token });
  const savedOnline = localStorage.getItem('rider_isOnline') === 'true';
  setIsOnline(savedOnline);
})();
```

(c) Gate rider-driven async effects on a real token so the empty-token placeholder never fires calls — poll effect (238-244) and resume effect (247-269) conditions become `if (!rider?.id || !rider?.token) return;` (same for the 220-229 refresh effect). Cached-token-less rider renders the UI instantly; real token lands within one round trip.

(d) refreshData success path (after `setActiveOrders`): persist:

```ts
writeDashCache({
  rider: { id: currentRider.id, name: currentRider.name, phone: currentRider.phone },
  stats: res.stats ?? null,
  activeOrders: (res.activeOrders as unknown as ActiveOrder[]) || [],
});
```

(e) `handleLogout` (276-294): add `clearDashCache();` next to the `rider_isOnline` removal.

(f) Blank gate (367) becomes a skeleton (same visual language as the sessionError block, minus error text):

```tsx
if (!rider) {
  return (
    <div className="min-h-screen bg-[#1C1C1C] text-white p-6 pb-24 flex flex-col items-center justify-center">
      <div className="w-6 h-6 border-2 border-[#E23744]/30 border-t-[#E23744] rounded-full animate-spin" />
      <p className="mt-4 text-[#9C9C9C] text-xs">Loading your dashboard…</p>
    </div>
  );
}
```

- [ ] **Step 6: Page tests → add + run:**

```tsx
// In hoisted mocks + vi.mock barrel: nothing new needed (no actions added).

it('seeds the screen from sessionStorage cache instantly (before getRiderSession answers)', async () => {
  sessionStorage.setItem('rider_dash_cache', JSON.stringify({
    rider: { id: 'cached-id', name: 'Cached Rider', phone: '9' },
    stats: null, activeOrders: [], savedAt: Date.now(),
  }));
  mocks.getRiderSession.mockReturnValue(new Promise(() => {})); // never answers
  render(<RiderDashboardPage />);
  expect(await screen.findByText(/Hi, Cached Rider/)).toBeInTheDocument();
  expect(screen.getByTestId('terminal-view')).toBeInTheDocument();
  sessionStorage.clear();
});

it('no cache and pending session -> skeleton, not blank', async () => {
  mocks.getRiderSession.mockReturnValue(new Promise(() => {}));
  render(<RiderDashboardPage />);
  expect(screen.getByText(/Loading your dashboard/)).toBeInTheDocument();
});

it('successful refresh persists the cache; logout clears it', async () => {
  render(<RiderDashboardPage />);
  await screen.findByTestId('terminal-view');
  expect(JSON.parse(sessionStorage.getItem('rider_dash_cache')!).rider.name).toBe('Test Rider');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Logout' })); });
  expect(sessionStorage.getItem('rider_dash_cache')).toBeNull();
});
```

(Add `sessionStorage.clear()` to the existing `afterEach` next to `localStorage.clear()`; the VC7 freeze test needs `mocks.getRiderDashboardData.mockReturnValue(pending())` already handled in Task 2; cache-writer inside refreshData runs under mocks — stats may be `null`, writeDashCache tolerates it.)

- [ ] **Step 7: Run → PASS** (`npx vitest run src/app/rider/dashboard/page.test.tsx src/tests/unit/lib/riderDashCache.test.ts --pool=forks --no-file-parallelism`).

- [ ] **Step 8: Commit**

```bash
git add src/lib/riderDashCache.ts src/tests/unit/lib/riderDashCache.test.ts src/app/rider/dashboard/page.tsx src/app/rider/dashboard/page.test.tsx
git commit -m "perf(rider): instant dashboard restore from per-session cache + skeleton gate"
```

### Task 4: Tier-3 verification gate

- [ ] **Step 1:** `npm run lint` → 0 errors (warnings allowed: 25 pre-existing).
- [ ] **Step 2:** `npm run test` → full unit suite green.
- [ ] **Step 3:** `npm run build` → success.
- [ ] **Step 4:** If any failure: fix, re-run failed tier only, amend nothing — new commit.
- [ ] **Step 5:** Smoke `npm run test:e2e:smoke` (rider flows in smoke set: owner-rider spec) must stay green.

## Self-review checklist (done while writing)

- Spec coverage: chatter cut (Task 2), one-trip poll (Task 1-2), instant restore + no blank (Task 3) — all mapped.
- No placeholders: every step has full code or exact anchors.
- Type consistency: `getRiderDashboardData` return used identically in Tasks 2-3; `fetchHistory(force)` signature matches Task 2/3 call sites.
- VC6/VC7 test updates are explicit (Task 2 Step 1) — no silent breakage.

## Known risks (accepted)

- Restored `activeOrders` may be a few seconds stale inside a session → tapping an action on a just-delivered order surfaces a server error toast; server remains the source of truth.
- Cache never holds the JWT (empty-token placeholder pattern); all calls gated on real token from `getRiderSession()`.

---

# Verification Criteria (RD-*) — the DONE definition

> These are behavior gates, not lint-style checks. `npm run lint`/`npm run test`/`npm run build` are the BASELINE (must pass, insufficient alone). A task counts as done only when every applicable RD-VC below is demonstrated by its named simulation/test with the stated observed outcome. Lint/build prove nothing about behavior.

## Part A — Behavior simulations (automated, run in CI/local)

**RD-1 — Idle chatter is one trip, not three.**
Behavior: rider sits on Terminal tab, does nothing, 60 seconds.
Must observe: dashboard-data requests fire at exactly the 10s cadence (mount + 6 ticks), and `getRiderStats`, `getRiderActiveOrders`, `getRider24HHistory` fire **zero** times during the whole window.
Proof: fake-timer test "poll calls getRiderDashboardData, not the 3 separate actions" (page.test.tsx) + console-call counter assertion.

**RD-2 — History tab never whispers in the background.**
Behavior: rider never opens History for 2+ minutes of polls.
Must observe: zero history requests across the entire window.
Proof: fake-timer test advancing ≥ 120s with History never clicked → `getRider24HHistory` never called.

**RD-3 — History loads once per visit, not per poll.**
Behavior: open History (request #1) → go to Terminal → back to History within 30s → must still be request #1; after 30s on History → request #2; pressing the manual Refresh button while on History forces a fresh history fetch regardless of the guard.
Proof: guard test + fake-timer variant asserting the 30s boundary flips the guard; refresh-click variant asserts `force=true` path.

**RD-4 — One authentication check per trip, server-side.**
Behavior: one dashboard-data request lands on the server.
Must observe: exactly ONE riders-table auth lookup (`verifyRiderToken` → 1 DB read), then orders+stats reads issued in parallel. NOT the current 3× (verify + re-verify + is_active re-check) pattern.
Proof: riderDashboardActions unit test asserts `verifyRiderToken` called once and `supabaseAdmin.from('riders')` called exactly once per combined call.

**RD-5 — Database load actually drops.**
Behavior: one combined request.
Must observe: total DB queries per request ≤ 5 (riders auth 1 + riders totals 1 + today count 1 + today agg 1 + active orders 1), i.e. ≥ 60% reduction vs the ~14/poll baseline (3 actions × auth chain).
Proof: unit test counting `supabaseAdmin.from(...)` invocations per combined call === 4 (+1 auth read inside mocked/unmocked verify — count documented in test comment).

**RD-6 — Login-expiry safety is untouched (VC6 semantics preserved).**
Behavior: (a) single definitive `authExpired` from the combined action → no redirect, no error banner; (b) thrown network error mid-poll → no redirect; (c) 3 consecutive definitive expiries → "Session expired" banner + redirect to login.
Proof: three updated page tests (formerly VC6 trio) using the combined-action mock.

**RD-7 — Reopen shows the last screen instantly (stale-then-fresh convergence).**
Behavior: warm cache exists; dashboard mounts while the session check is still in flight.
Must observe: "Hi, <cached name>" + last-known orders/earnings rendered BEFORE `getRiderSession()` resolves; then, within the first poll tick (≤10s), the displayed values converge to fresh server values (assert a changed field swaps from cached → fresh).
Proof: page test with a never-resolving-then-resolving session mock + advancing one poll tick asserting the value swap.

**RD-8 — No blank screen, ever.**
Behavior: fresh open, no cache, slow network (session pending).
Must observe: a visible loading skeleton within the first paint — never `null`/white.
Proof: page test asserting skeleton text while session promise is pending.

**RD-9 — The login token never lands in any cache.**
Behavior: after a successful refresh + cache write.
Must observe: `sessionStorage` entry contains `rider: {id, name, phone}` and NO `token` field anywhere in the serialized payload; while the placeholder rider (token `''`) is displayed, the app issues **no** authenticated calls (poll/resume gated on real token).
Proof: page test greps the serialized cache for the mocked token string (must be absent) + fake-timer test asserting no server call occurs before `getRiderSession()` resolves.

**RD-10 — Cache lifecycle is correct.**
Behavior: full session lifecycle.
Must observe: cache written after each successful refresh; cleared on logout; cleared + redirect (never stale content lingering) when the mount-time session check fails; reads as null after 5 min TTL.
Proof: lifecycle test + riderDashCache.test.ts TTL case.

## Part B — Live simulations (against the deployed app; run in the goal session)

**RDL-1 — Network-observed chatter on the real app.**
Simulation: Playwright drives https://go4bite.vercel.app/rider/dashboard (rider session via login or cookie injection), sits on Terminal for 60s, records all requests to the server-action endpoint.
Must observe: ≤ 7 dashboard-data requests in 60s (mount + 6 polls) and 0 history requests.

**RDL-2 — History behavior on the real app.**
Simulation: same session; click History → away → back within 30s.
Must observe: exactly 1 history request total across both visits; a second visit after 30s adds exactly 1.

**RDL-3 — Perceived reopen speed.**
Simulation: warm session; reload the dashboard page twice; measure time-to-"Hi, <name>" paint on the second load.
Must observe: name paints in the first contentful batch (≪ time-to-server-data); no white gap where the screen is empty.

**Gate rule:** Part A VCs are the merge gate (all green before commit of the last task). Part B runs after Vercel deploys and is the user-facing proof. Any RD/RDL failure = work is NOT done, regardless of lint/build/test-green.
