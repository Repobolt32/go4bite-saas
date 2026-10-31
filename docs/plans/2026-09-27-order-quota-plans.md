# Order Quota + Plans Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make monthly order usage and plan/quota billing visible to the owner (meter, plan page, UPI statement) — without ever blocking an order.

**Architecture:** License payload on the central Supabase gains optional plan fields (`plan_id`, `included_orders`, `overage_rate`, `price_locked`); `src/lib/license.ts` reads them forward-compatibly (missing fields = legacy/unlimited). A new advisory server action `getMonthlyUsage()` derives the month's order count from `orders.created_at` (IST billing month) and computes overage from a static 4-entry plan catalog in `src/lib/plans.ts`. Owner UI (dashboard banner + `/admin/plan` page) renders meter, plan card, and manual-UPI statement. Nothing in this plan touches `orderActions.ts` or checkout — a source-regex test enforces that.

**Tech Stack:** Next.js App Router server actions, Supabase (service-role count query), Vitest + Testing Library, Tailwind.

**Specs:** `todo.md:71-137` (19 tasks), `credit-system.md`, pricing final 2026-09-27.

## Global Constraints

- **NEVER block, throttle, or gate orders at quota** — overage is a billing event only (`credit-system.md` Rule 1). No edits to `src/app/actions/orderActions.ts` or `src/components/CheckoutForm.tsx` allowed in this plan; Task 6 adds a test that fails if anyone adds one.
- **Manual UPI only** — no Razorpay subscription/webhook/SaaS-fee code anywhere.
- **License gate backward compatible** — existing central rows without plan fields must behave exactly as today (treated as legacy/unlimited). `LicenseLock.tsx` and `checkLicense()`/`getLicenseState()` semantics unchanged; only additive changes to `src/lib/license.ts`.
- **Do NOT build** (explicit non-goals): self-serve checkout, auto-proration, plan downgrade flows, prepaid credit packs, PDF/invoicing engine, multi-tenant `tenant_id`.
- **Copy rules:** customer-facing copy never says "overage"/"credit purchase"/"you must upgrade". Owner-facing admin UI uses the spec's exact phrasing: `"62 over plan (₹155)"` and `"extra orders — 62 × ₹2.50"`.
- Server actions return `{ success, data?, error? }` and try/catch every async operation. TypeScript strict — no `any`.
- Usage failures must degrade to "show nothing" — never throw to the UI, never affect ordering.
- End of plan: `npm run lint`, `npm run test`, `npm run build` all pass.

---

### Task 1: License plan fields (central SQL doc + `getLicensePlanInfo`)

**Files:**
- Modify: `src/lib/license.ts` (change fetch to `select=*`, add `LicenseRow`, `LicensePlanInfo`, `getLicensePlanInfo()`)
- Test: `src/tests/unit/lib/license.test.ts` (extend — widen `mockRow` type + 5 new cases)
- Create: `docs/central-license-plan-fields.sql`
- Modify: `docs/DEPLOY-CHECKLIST.md` (append Plan/Quota section)

**Interfaces:**
- Consumes: existing `isConfigured()`, `evaluateState()`, fetch pattern in `license.ts:35-60`.
- Produces (Task 3 depends on these exact signatures):

```ts
export interface LicensePlanInfo {
  state: LicenseState;            // 'unconfigured' | 'active' | 'grace' | 'locked' | 'fail_open'
  planId: string | null;          // null = legacy license (pre-plan) → treat as unlimited
  includedOrders: number | null;  // null = unlimited (or column absent)
  overageRateINR: number;         // defaults to 2.5 when column absent
  priceLocked: boolean;
  planExpiry: string | null;
}
export async function getLicensePlanInfo(): Promise<LicensePlanInfo | null> // null only when unconfigured
```

- [ ] **Step 1: Widen `mockRow` and add failing tests to `src/tests/unit/lib/license.test.ts`**

Replace the `mockRow` helper signature (line 22) so extra plan fields are allowed:

```ts
function mockRow(row: Record<string, unknown> | null) {
  fetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    json: () => Promise.resolve(row ? [row] : []),
  });
}
```

Append these cases inside the existing `describe('license', ...)` block:

```ts
  it('fetches license row with select=* (forward-compatible)', async () => {
    mockRow({ plan_expiry: '2999-01-01', active: true });
    const { getLicensePlanInfo } = await import('@/lib/license');
    await getLicensePlanInfo();
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('select=*'), expect.anything());
  });

  it('getLicensePlanInfo parses plan fields from full row', async () => {
    mockRow({
      plan_expiry: '2027-03-31',
      active: true,
      plan_id: 'starter',
      included_orders: 250,
      overage_rate: 2.5,
      price_locked: true,
    });
    const { getLicensePlanInfo } = await import('@/lib/license');
    const info = await getLicensePlanInfo();
    expect(info).toEqual({
      state: 'active',
      planId: 'starter',
      includedOrders: 250,
      overageRateINR: 2.5,
      priceLocked: true,
      planExpiry: '2027-03-31',
    });
  });

  it('getLicensePlanInfo treats legacy rows (no plan fields) as unlimited', async () => {
    mockRow({ plan_expiry: '2999-01-01', active: true });
    const { getLicensePlanInfo } = await import('@/lib/license');
    const info = await getLicensePlanInfo();
    expect(info?.planId).toBeNull();
    expect(info?.includedOrders).toBeNull();
    expect(info?.overageRateINR).toBe(2.5);
    expect(info?.priceLocked).toBe(false);
  });

  it('getLicensePlanInfo returns null when unconfigured', async () => {
    delete process.env.NEXT_PUBLIC_RESTO_ID;
    const { getLicensePlanInfo } = await import('@/lib/license');
    await expect(getLicensePlanInfo()).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('getLicensePlanInfo fails open to legacy defaults when central is down', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500, json: () => Promise.resolve({}) });
    const { getLicensePlanInfo } = await import('@/lib/license');
    const info = await getLicensePlanInfo();
    expect(info?.state).toBe('fail_open');
    expect(info?.planId).toBeNull();
    expect(info?.priceLocked).toBe(false);
  });
```

- [ ] **Step 2: Run tests — expect FAIL**

Run: `npx vitest run src/tests/unit/lib/license.test.ts`
Expected: FAIL — `getLicensePlanInfo` is not exported / URL contains `select=plan_expiry,active`.

- [ ] **Step 3: Implement in `src/lib/license.ts`**

Replace the row type + state evaluation + fetch (current lines 23-60) with:

```ts
interface LicenseRow {
  plan_expiry: string;
  active: boolean;
  plan_id?: string | null;
  included_orders?: number | null;
  overage_rate?: number | null;
  price_locked?: boolean | null;
}

function evaluateState(row: LicenseRow | null): LicenseState {
  if (!row) return 'locked';
  if (!row.active) return 'locked';
  const expiry = new Date(`${row.plan_expiry}T23:59:59`);
  if (Number.isNaN(expiry.getTime())) return 'fail_open';
  const now = Date.now();
  const graceEnd = expiry.getTime() + GRACE_DAYS * 24 * 60 * 60 * 1000;
  if (expiry.getTime() >= now) return 'active';
  if (graceEnd >= now) return 'grace';
  return 'locked';
}

async function fetchLicenseRow(): Promise<{ row: LicenseRow | null; state: LicenseState }> {
  if (!isConfigured()) return { row: null, state: 'unconfigured' };

  const url =
    `${process.env.NEXT_PUBLIC_LICENSE_URL}/rest/v1/restaurants` +
    `?restaurant_id=eq.${encodeURIComponent(process.env.NEXT_PUBLIC_RESTO_ID as string)}` +
    `&select=*`;

  try {
    const res = await fetch(url, {
      headers: {
        apikey: process.env.NEXT_PUBLIC_LICENSE_ANON_KEY as string,
        Authorization: `Bearer ${process.env.NEXT_PUBLIC_LICENSE_ANON_KEY as string}`,
      },
    });
    if (!res.ok) {
      logger.error(`[license] Central license service returned ${res.status} — failing open`);
      return { row: null, state: 'fail_open' };
    }
    const rows = (await res.json()) as LicenseRow[];
    const row = rows[0] ?? null;
    return { row, state: evaluateState(row) };
  } catch (err) {
    logger.error('[license] Failed to reach central license service — failing open', err);
    return { row: null, state: 'fail_open' };
  }
}

async function fetchLicenseState(): Promise<LicenseState> {
  return (await fetchLicenseRow()).state;
}
```

Add after `resetLicenseCache()` (end of file):

```ts
const DEFAULT_OVERAGE_RATE = 2.5;

export interface LicensePlanInfo {
  state: LicenseState;
  planId: string | null;
  includedOrders: number | null;
  overageRateINR: number;
  priceLocked: boolean;
  planExpiry: string | null;
}

/**
 * Fresh plan/quota view of the central license row (advisory only —
 * never used to gate order placement). null = license unconfigured.
 * Missing plan fields = legacy license → treated as unlimited.
 */
export async function getLicensePlanInfo(): Promise<LicensePlanInfo | null> {
  const { row, state } = await fetchLicenseRow();
  if (state === 'unconfigured') return null;
  return {
    state,
    planId: row?.plan_id ?? null,
    includedOrders: typeof row?.included_orders === 'number' ? row.included_orders : null,
    overageRateINR: typeof row?.overage_rate === 'number' ? row.overage_rate : DEFAULT_OVERAGE_RATE,
    priceLocked: row?.price_locked === true,
    planExpiry: row?.plan_expiry ?? null,
  };
}
```

- [ ] **Step 4: Run full license suite — expect PASS**

Run: `npx vitest run src/tests/unit/lib/license.test.ts`
Expected: all tests pass (old 9 + new 5), confirming `checkLicense`/`getLicenseState` semantics unchanged.

- [ ] **Step 5: Create `docs/central-license-plan-fields.sql`**

```sql
-- Run ONCE on the CENTRAL license Supabase project (NOT the per-restaurant clone).
-- Adds plan/quota fields read by src/lib/license.ts getLicensePlanInfo().
-- Safe in any order vs. app deploy: the app treats missing fields as legacy/unlimited.

ALTER TABLE public.restaurants
  ADD COLUMN IF NOT EXISTS plan_id TEXT,
  ADD COLUMN IF NOT EXISTS included_orders INTEGER,
  ADD COLUMN IF NOT EXISTS overage_rate NUMERIC(6, 2),
  ADD COLUMN IF NOT EXISTS price_locked BOOLEAN NOT NULL DEFAULT false;

-- Optional: assign existing restaurants to a plan (uncomment and edit per restaurant).
-- Plan ids: 'starter' (250) | 'growth' (1000) | 'pro' (unlimited) | 'enterprise' (custom)
-- UPDATE public.restaurants
--   SET plan_id = 'starter', included_orders = 250, overage_rate = 2.50
--   WHERE plan_id IS NULL;
```

- [ ] **Step 6: Append to `docs/DEPLOY-CHECKLIST.md`**

```markdown
## Plan / Quota (central license DB)

- One time: run `docs/central-license-plan-fields.sql` on the CENTRAL license Supabase project.
- Plan change (manual, owner-side): `UPDATE public.restaurants SET plan_id='growth', included_orders=1000, overage_rate=2.50, price_locked=false WHERE restaurant_id='<NEXT_PUBLIC_RESTO_ID>';` — visible on next dashboard load. Mid-month changes take effect immediately: usage is recomputed against the new `included_orders` each fetch, so credit accrual stops at swap time (credit-system.md Rule 5).
- NEVER add quota checks to order placement — overage is billing-only (see `credit-system.md`).
```

- [ ] **Step 7: Commit**

```bash
git add src/lib/license.ts src/tests/unit/lib/license.test.ts docs/central-license-plan-fields.sql docs/DEPLOY-CHECKLIST.md
git commit -m "feat(license): plan fields via select=* + getLicensePlanInfo (legacy = unlimited)"
```

---

### Task 2: Plan catalog + billing math (`src/lib/plans.ts`)

**Files:**
- Create: `src/lib/plans.ts`
- Test: `src/tests/unit/lib/plans.test.ts`

**Interfaces:**
- Consumes: nothing (pure functions).
- Produces (Tasks 3-5 depend on these exact names):

```ts
export interface Plan { id: 'starter'|'growth'|'pro'|'enterprise'; name: string; priceINR: number|null; includedOrders: number|null; overageRateINR: number }
export const PLANS: Record<Plan['id'], Plan>
export function resolvePlan(planId: string | null | undefined): Plan | null // null = legacy/unknown
export function computeOverage(ordersUsed: number, includedOrders: number | null, overageRateINR: number): { overageOrders: number; chargeINR: number }
export function getIstBillingMonthStart(nowMs?: number): string // ISO UTC instant of 1st 00:00 IST
export function getIstDayOfMonth(nowMs?: number): { day: number; daysInMonth: number }
export function getIstBillingMonthLabel(nowMs?: number): string // "September 2026"
export function daysUntilPlanExpiry(planDate: string | null | undefined, nowMs?: number): number | null
```

- [ ] **Step 1: Write failing test `src/tests/unit/lib/plans.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import {
  PLANS,
  resolvePlan,
  computeOverage,
  getIstBillingMonthStart,
  getIstDayOfMonth,
  getIstBillingMonthLabel,
  daysUntilPlanExpiry,
} from '@/lib/plans';

describe('plan catalog (final pricing 2026-09-27)', () => {
  it('matches owner-signed pricing', () => {
    expect(PLANS.starter).toMatchObject({ priceINR: 999, includedOrders: 250, overageRateINR: 2.5 });
    expect(PLANS.growth).toMatchObject({ priceINR: 2999, includedOrders: 1000, overageRateINR: 2.5 });
    expect(PLANS.pro).toMatchObject({ priceINR: 6999, includedOrders: null });
    expect(PLANS.enterprise).toMatchObject({ priceINR: null, includedOrders: null });
  });

  it('resolvePlan returns null for legacy/unknown ids', () => {
    expect(resolvePlan(null)).toBeNull();
    expect(resolvePlan(undefined)).toBeNull();
    expect(resolvePlan('nonsense')).toBeNull();
    expect(resolvePlan('starter')?.name).toBe('Starter');
  });
});

describe('computeOverage', () => {
  it('zero when under plan', () => {
    expect(computeOverage(42, 250, 2.5)).toEqual({ overageOrders: 0, chargeINR: 0 });
  });
  it('zero at exact limit', () => {
    expect(computeOverage(250, 250, 2.5)).toEqual({ overageOrders: 0, chargeINR: 0 });
  });
  it('312 used → 62 over → ₹155', () => {
    expect(computeOverage(312, 250, 2.5)).toEqual({ overageOrders: 62, chargeINR: 155 });
  });
  it('unlimited (null included) never accrues', () => {
    expect(computeOverage(99999, null, 2.5)).toEqual({ overageOrders: 0, chargeINR: 0 });
  });
});

describe('IST billing month', () => {
  it('month starts at IST midnight (18:30 UTC prior day)', () => {
    expect(getIstBillingMonthStart(Date.UTC(2026, 8, 15, 10, 0, 0))).toBe('2026-08-31T18:30:00.000Z');
  });

  it('rolls over exactly at 00:00 IST', () => {
    expect(getIstBillingMonthStart(Date.UTC(2026, 8, 30, 18, 29, 59))).toBe('2026-08-31T18:30:00.000Z');
    expect(getIstBillingMonthStart(Date.UTC(2026, 8, 30, 18, 30, 0))).toBe('2026-09-30T18:30:00.000Z');
  });

  it('label uses IST month/year', () => {
    expect(getIstBillingMonthLabel(Date.UTC(2026, 8, 30, 18, 29, 59))).toBe('September 2026');
    expect(getIstBillingMonthLabel(Date.UTC(2026, 8, 30, 18, 30, 0))).toBe('October 2026');
  });

  it('day of month computed in IST', () => {
    expect(getIstDayOfMonth(Date.UTC(2026, 8, 30, 18, 30, 0))).toEqual({ day: 1, daysInMonth: 31 });
    expect(getIstDayOfMonth(Date.UTC(2026, 8, 15, 10, 0, 0))).toEqual({ day: 15, daysInMonth: 30 });
  });
});

describe('daysUntilPlanExpiry', () => {
  it('null for missing or invalid dates', () => {
    expect(daysUntilPlanExpiry(null)).toBeNull();
    expect(daysUntilPlanExpiry(undefined)).toBeNull();
    expect(daysUntilPlanExpiry('not-a-date')).toBeNull();
  });

  it('counts up to 23:59:59 IST on the expiry date', () => {
    const now = Date.UTC(2026, 8, 28, 12, 0, 0); // Sep 28 17:30 IST → Sep 30 23:59:59 IST ≈ 2.27d → ceil 3
    expect(daysUntilPlanExpiry('2026-09-30', now)).toBe(3);
  });
});
```

- [ ] **Step 2: Run — expect FAIL**

Run: `npx vitest run src/tests/unit/lib/plans.test.ts`
Expected: FAIL — cannot resolve `@/lib/plans`.

- [ ] **Step 3: Implement `src/lib/plans.ts`**

```ts
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export interface Plan {
  id: 'starter' | 'growth' | 'pro' | 'enterprise';
  name: string;
  priceINR: number | null;
  includedOrders: number | null;
  overageRateINR: number;
}

export const PLANS: Record<Plan['id'], Plan> = {
  starter: { id: 'starter', name: 'Starter', priceINR: 999, includedOrders: 250, overageRateINR: 2.5 },
  growth: { id: 'growth', name: 'Growth', priceINR: 2999, includedOrders: 1000, overageRateINR: 2.5 },
  pro: { id: 'pro', name: 'Pro', priceINR: 6999, includedOrders: null, overageRateINR: 0 },
  enterprise: { id: 'enterprise', name: 'Enterprise', priceINR: null, includedOrders: null, overageRateINR: 0 },
};

/** null planId / unknown id = legacy license (pre-plan) → unlimited. */
export function resolvePlan(planId: string | null | undefined): Plan | null {
  if (!planId) return null;
  return PLANS[planId as Plan['id']] ?? null;
}

export function computeOverage(
  ordersUsed: number,
  includedOrders: number | null,
  overageRateINR: number
): { overageOrders: number; chargeINR: number } {
  if (includedOrders === null) return { overageOrders: 0, chargeINR: 0 };
  const overageOrders = Math.max(0, ordersUsed - includedOrders);
  return { overageOrders, chargeINR: Math.round(overageOrders * overageRateINR * 100) / 100 };
}

/** ISO UTC instant of the 1st day 00:00 IST of the billing month containing nowMs. */
export function getIstBillingMonthStart(nowMs: number = Date.now()): string {
  const ist = new Date(nowMs + IST_OFFSET_MS);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - IST_OFFSET_MS).toISOString();
}

export function getIstDayOfMonth(nowMs: number = Date.now()): { day: number; daysInMonth: number } {
  const ist = new Date(nowMs + IST_OFFSET_MS);
  return {
    day: ist.getUTCDate(),
    daysInMonth: new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() + 1, 0)).getUTCDate(),
  };
}

export function getIstBillingMonthLabel(nowMs: number = Date.now()): string {
  const ist = new Date(nowMs + IST_OFFSET_MS);
  return `${MONTHS[ist.getUTCMonth()]} ${ist.getUTCFullYear()}`;
}

/** Whole days until 23:59:59 IST on planDate (ceil). null when unknown/invalid. */
export function daysUntilPlanExpiry(
  planDate: string | null | undefined,
  nowMs: number = Date.now()
): number | null {
  if (!planDate) return null;
  const expiry = new Date(`${planDate}T23:59:59+05:30`);
  if (Number.isNaN(expiry.getTime())) return null;
  return Math.ceil((expiry.getTime() - nowMs) / (24 * 60 * 60 * 1000));
}
```

- [ ] **Step 4: Run — expect PASS**

Run: `npx vitest run src/tests/unit/lib/plans.test.ts`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/lib/plans.ts src/tests/unit/lib/plans.test.ts
git commit -m "feat(plans): static 4-tier catalog + overage math + IST billing helpers"
```

---

### Task 3: `getMonthlyUsage()` server action

**Files:**
- Create: `src/app/actions/usageActions.ts`
- Test: `src/tests/unit/actions/usageActions.test.ts`

**Interfaces:**
- Consumes: `getLicensePlanInfo()` (Task 1), `resolvePlan/computeOverage/getIstBillingMonthStart/getIstDayOfMonth/daysUntilPlanExpiry` (Task 2), `verifyAdminSession()` from `@/lib/auth` (returns `{ success, error? }`), `supabaseAdmin` lazy proxy.
- Produces (Tasks 4-5):

```ts
export interface MonthlyUsageData {
  ordersUsed: number;
  planId: string | null;
  planName: string;              // 'Starter' | 'Growth' | 'Pro' | 'Enterprise' | 'Legacy'
  priceINR: number | null;
  includedOrders: number | null;
  unlimited: boolean;
  overageOrders: number;
  overageChargeINR: number;
  priceLocked: boolean;
  planExpiry: string | null;
  licenseState: LicenseState;
  daysUntilExpiry: number | null;
  istDay: number;
  istDaysInMonth: number;
}
export async function getMonthlyUsage(): Promise<{ success: boolean; data?: MonthlyUsageData; error?: string }>
```

- [ ] **Step 1: Write failing test `src/tests/unit/actions/usageActions.test.ts`**

```ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  verifyAdminSession: vi.fn(),
  getLicensePlanInfo: vi.fn(),
  countSelect: vi.fn(),
  countIs: vi.fn(),
  countGte: vi.fn(),
  loggerWarn: vi.fn(),
  loggerError: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ verifyAdminSession: mocks.verifyAdminSession }));
vi.mock('@/lib/license', () => ({ getLicensePlanInfo: mocks.getLicensePlanInfo }));
vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: vi.fn(() => ({ select: mocks.countSelect })) },
}));
vi.mock('@/lib/logger', () => ({
  logger: { warn: mocks.loggerWarn, error: mocks.loggerError, info: vi.fn() },
}));

import { getMonthlyUsage } from '@/app/actions/usageActions';

const starterInfo = {
  state: 'active' as const,
  planId: 'starter',
  includedOrders: 250,
  overageRateINR: 2.5,
  priceLocked: false,
  planExpiry: '2027-03-31',
};

describe('getMonthlyUsage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verifyAdminSession.mockResolvedValue({ success: true });
    mocks.getLicensePlanInfo.mockResolvedValue(starterInfo);
    mocks.countSelect.mockReturnValue({ is: mocks.countIs });
    mocks.countIs.mockReturnValue({ gte: mocks.countGte });
    mocks.countGte.mockResolvedValue({ count: 42, error: null });
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-15T10:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('rejects when admin session missing', async () => {
    mocks.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
    await expect(getMonthlyUsage()).resolves.toEqual({ success: false, error: 'Unauthorized' });
    expect(mocks.countGte).not.toHaveBeenCalled();
  });

  it('returns success:false when license unconfigured (UI shows nothing)', async () => {
    mocks.getLicensePlanInfo.mockResolvedValue(null);
    const res = await getMonthlyUsage();
    expect(res.success).toBe(false);
  });

  it('returns success:false when count query errors (UI shows nothing)', async () => {
    mocks.countGte.mockResolvedValue({ count: null, error: { message: 'boom' } });
    const res = await getMonthlyUsage();
    expect(res.success).toBe(false);
  });

  it('counts orders from IST billing-month start', async () => {
    const res = await getMonthlyUsage();
    expect(res.success).toBe(true);
    expect(mocks.countGte).toHaveBeenCalledWith('created_at', '2026-08-31T18:30:00.000Z');
    expect(mocks.countIs).toHaveBeenCalledWith('deleted_at', null);
  });

  it('under plan → no overage', async () => {
    const res = await getMonthlyUsage();
    expect(res.data).toMatchObject({
      ordersUsed: 42,
      planName: 'Starter',
      includedOrders: 250,
      unlimited: false,
      overageOrders: 0,
      overageChargeINR: 0,
      priceINR: 999,
      istDay: 15,
      istDaysInMonth: 30,
    });
  });

  it('over plan → 62 over → ₹155', async () => {
    mocks.countGte.mockResolvedValue({ count: 312, error: null });
    const res = await getMonthlyUsage();
    expect(res.data).toMatchObject({ ordersUsed: 312, overageOrders: 62, overageChargeINR: 155 });
  });

  it('legacy license (no plan fields) = unlimited', async () => {
    mocks.getLicensePlanInfo.mockResolvedValue({
      state: 'active',
      planId: null,
      includedOrders: null,
      overageRateINR: 2.5,
      priceLocked: false,
      planExpiry: null,
    });
    const res = await getMonthlyUsage();
    expect(res.data).toMatchObject({
      planName: 'Legacy',
      unlimited: true,
      includedOrders: null,
      overageOrders: 0,
      daysUntilExpiry: null,
    });
  });

  it('thrown errors resolve success:false instead of throwing', async () => {
    mocks.countGte.mockRejectedValue(new Error('network'));
    const res = await getMonthlyUsage();
    expect(res.success).toBe(false);
  });
});
```

- [ ] **Step 2: Run — expect FAIL**

Run: `npx vitest run src/tests/unit/actions/usageActions.test.ts`
Expected: FAIL — module `@/app/actions/usageActions` not found.

- [ ] **Step 3: Implement `src/app/actions/usageActions.ts`**

```ts
'use server';

import { verifyAdminSession } from '@/lib/auth';
import { getLicensePlanInfo, type LicenseState } from '@/lib/license';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { logger } from '@/lib/logger';
import {
  resolvePlan,
  computeOverage,
  getIstBillingMonthStart,
  getIstDayOfMonth,
  daysUntilPlanExpiry,
} from '@/lib/plans';

export interface MonthlyUsageData {
  ordersUsed: number;
  planId: string | null;
  planName: string;
  priceINR: number | null;
  includedOrders: number | null;
  unlimited: boolean;
  overageOrders: number;
  overageChargeINR: number;
  priceLocked: boolean;
  planExpiry: string | null;
  licenseState: LicenseState;
  daysUntilExpiry: number | null;
  istDay: number;
  istDaysInMonth: number;
}

/**
 * Advisory usage meter for the owner dashboard. NEVER gates order
 * placement — orderActions must never import this module (enforced by
 * src/tests/unit/actions/quota-no-gate.test.ts). Any failure returns
 * { success: false } so the UI renders nothing.
 */
export async function getMonthlyUsage(): Promise<{
  success: boolean;
  data?: MonthlyUsageData;
  error?: string;
}> {
  try {
    const auth = await verifyAdminSession();
    if (!auth.success) return { success: false, error: auth.error ?? 'Unauthorized' };

    const info = await getLicensePlanInfo();
    if (!info) return { success: false, error: 'License unconfigured' };

    const { count, error } = await supabaseAdmin
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .is('deleted_at', null)
      .gte('created_at', getIstBillingMonthStart());
    if (error || count === null) {
      logger.warn('[usage] monthly order count failed', { error });
      return { success: false, error: error?.message ?? 'Count unavailable' };
    }

    const plan = resolvePlan(info.planId);
    const includedOrders = info.includedOrders ?? plan?.includedOrders ?? null;
    const { overageOrders, chargeINR } = computeOverage(count, includedOrders, info.overageRateINR);
    const { day, daysInMonth } = getIstDayOfMonth();

    return {
      success: true,
      data: {
        ordersUsed: count,
        planId: info.planId,
        planName: plan?.name ?? 'Legacy',
        priceINR: plan?.priceINR ?? null,
        includedOrders,
        unlimited: includedOrders === null,
        overageOrders,
        overageChargeINR: chargeINR,
        priceLocked: info.priceLocked,
        planExpiry: info.planExpiry,
        licenseState: info.state,
        daysUntilExpiry: daysUntilPlanExpiry(info.planExpiry),
        istDay: day,
        istDaysInMonth: daysInMonth,
      },
    };
  } catch (err) {
    logger.error('[usage] getMonthlyUsage failed', err);
    return { success: false, error: 'Usage unavailable' };
  }
}
```

- [ ] **Step 4: Run — expect PASS**

Run: `npx vitest run src/tests/unit/actions/usageActions.test.ts src/tests/unit/lib/license.test.ts src/tests/unit/lib/plans.test.ts`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/app/actions/usageActions.ts src/tests/unit/actions/usageActions.test.ts
git commit -m "feat(usage): getMonthlyUsage server action (advisory, IST month, never gates)"
```

---

### Task 4: Dashboard banner + wiring

**Files:**
- Create: `src/components/owner/PlanUsageBanner.tsx`
- Modify: `src/components/owner/OwnerDashboardClient.tsx` (import + one render line after header, current line 216)
- Test: `src/tests/unit/components/PlanUsageBanner.test.tsx` (new)
- Modify (add `vi.mock('@/app/actions/usageActions', ...)`): `src/tests/unit/components/OwnerDashboardClient.test.tsx`, `src/tests/unit/components/OwnerDashboard.timer.test.tsx`, `src/tests/unit/components/MergeAlertDashboard.test.tsx`

**Interfaces:**
- Consumes: `getMonthlyUsage()`, `MonthlyUsageData` (Task 3).
- Produces: `<PlanUsageBanner />` — zero-prop client component, renders `null` on any failure.

- [ ] **Step 1: Write failing test `src/tests/unit/components/PlanUsageBanner.test.tsx`**

```tsx
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ getMonthlyUsage: vi.fn() }));

vi.mock('@/app/actions/usageActions', () => ({ getMonthlyUsage: mocks.getMonthlyUsage }));

import PlanUsageBanner from '@/components/owner/PlanUsageBanner';

const baseData = {
  ordersUsed: 42,
  planId: 'starter',
  planName: 'Starter',
  priceINR: 999,
  includedOrders: 250,
  unlimited: false,
  overageOrders: 0,
  overageChargeINR: 0,
  priceLocked: false,
  planExpiry: '2027-03-31',
  licenseState: 'active' as const,
  daysUntilExpiry: 200,
  istDay: 15,
  istDaysInMonth: 30,
};

describe('PlanUsageBanner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows "42 / 250" when under plan', async () => {
    mocks.getMonthlyUsage.mockResolvedValue({ success: true, data: baseData });
    render(<PlanUsageBanner />);
    expect(await screen.findByText('42 / 250')).toBeInTheDocument();
  });

  it('shows over-plan line: 62 over plan (₹155)', async () => {
    mocks.getMonthlyUsage.mockResolvedValue({
      success: true,
      data: { ...baseData, ordersUsed: 312, overageOrders: 62, overageChargeINR: 155 },
    });
    render(<PlanUsageBanner />);
    expect(await screen.findByText(/62 over plan \(₹155\)/)).toBeInTheDocument();
  });

  it('renders nothing when usage fetch fails', async () => {
    mocks.getMonthlyUsage.mockResolvedValue({ success: false, error: 'x' });
    const { container } = render(<PlanUsageBanner />);
    await waitFor(() => expect(container.innerHTML).toBe(''));
  });

  it('renders nothing when the action rejects', async () => {
    mocks.getMonthlyUsage.mockRejectedValue(new Error('boom'));
    const { container } = render(<PlanUsageBanner />);
    await waitFor(() => expect(container.innerHTML).toBe(''));
  });

  it('shows renewal notice within 3 days', async () => {
    mocks.getMonthlyUsage.mockResolvedValue({
      success: true,
      data: { ...baseData, daysUntilExpiry: 2 },
    });
    render(<PlanUsageBanner />);
    expect(await screen.findByText(/Renewal due in 2 days/)).toBeInTheDocument();
  });

  it('shows unlimited count without a denominator', async () => {
    mocks.getMonthlyUsage.mockResolvedValue({
      success: true,
      data: { ...baseData, unlimited: true, includedOrders: null, planName: 'Pro' },
    });
    render(<PlanUsageBanner />);
    expect(await screen.findByText('42')).toBeInTheDocument();
    expect(screen.getByText(/orders this month — Pro/)).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run — expect FAIL**

Run: `npx vitest run src/tests/unit/components/PlanUsageBanner.test.tsx`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `src/components/owner/PlanUsageBanner.tsx`**

```tsx
'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { getMonthlyUsage, type MonthlyUsageData } from '@/app/actions/usageActions';

export default function PlanUsageBanner() {
  const [usage, setUsage] = useState<MonthlyUsageData | null>(null);

  useEffect(() => {
    let live = true;
    getMonthlyUsage()
      .then((res) => {
        if (live && res.success && res.data) setUsage(res.data);
      })
      .catch(() => {
        // Advisory meter — failure means render nothing, never disrupt the dashboard.
      });
    return () => {
      live = false;
    };
  }, []);

  if (!usage) return null;

  const renewalSoon = usage.daysUntilExpiry !== null && usage.daysUntilExpiry <= 3;
  const inGrace = usage.licenseState === 'grace';

  return (
    <div
      data-testid="plan-usage-banner"
      className="bg-white border border-slate-200 rounded-[2rem] px-6 py-4 flex flex-wrap items-center gap-x-6 gap-y-2"
    >
      <div className="flex items-baseline gap-3">
        <span className="text-2xl font-black text-slate-900">
          {usage.unlimited
            ? `${usage.ordersUsed}`
            : `${usage.ordersUsed} / ${usage.includedOrders}`}
        </span>
        <span className="text-xs font-black uppercase tracking-[0.2em] text-slate-400">
          {usage.unlimited
            ? `orders this month — ${usage.planName}`
            : 'orders this month'}
        </span>
      </div>

      <div className="text-sm font-bold">
        {usage.overageOrders > 0 && (
          <span className="text-amber-600">
            {`${usage.ordersUsed} orders — ${usage.overageOrders} over plan (₹${usage.overageChargeINR})`}
          </span>
        )}
        <span className="text-slate-400 ml-4">{`Day ${usage.istDay} of ${usage.istDaysInMonth}`}</span>
      </div>

      <Link
        href="/admin/plan"
        className="ml-auto text-xs font-black uppercase tracking-[0.2em] text-primary hover:underline"
      >
        View plan
      </Link>

      {renewalSoon && (
        <p className="w-full text-sm font-bold text-amber-700 bg-amber-50 border border-amber-100 rounded-2xl px-4 py-2">
          {inGrace
            ? `Plan expired — inside the grace period. ${usage.priceINR !== null ? `Pay ₹${usage.priceINR} to restore services.` : 'Contact platform to renew.'}`
            : `Renewal due in ${usage.daysUntilExpiry} ${usage.daysUntilExpiry === 1 ? 'day' : 'days'} — ${usage.priceINR !== null ? `pay ₹${usage.priceINR} to keep the menu online.` : 'contact platform to renew.'}`}
          {' '}
          <Link href="/admin/plan" className="underline">
            View statement
          </Link>
        </p>
      )}
    </div>
  );
}
```

- [ ] **Step 4: Run banner test — expect PASS**

Run: `npx vitest run src/tests/unit/components/PlanUsageBanner.test.tsx`
Expected: all 6 pass.

- [ ] **Step 5: Wire into `OwnerDashboardClient.tsx`**

Add import after line 14 (`import RiderPayoutsPanel from './RiderPayoutsPanel';`):

```tsx
import PlanUsageBanner from './PlanUsageBanner';
```

Insert after the header block closing `</div>` (after current line 216, before the `{/* Confirmed Orders (Bell Ringing) */}` comment):

```tsx
      {/* Plan usage meter — advisory; renders nothing if usage is unavailable */}
      <PlanUsageBanner />
```

- [ ] **Step 6: Mock `usageActions` in the 3 existing dashboard test files**

In each of `OwnerDashboardClient.test.tsx`, `OwnerDashboard.timer.test.tsx`, `MergeAlertDashboard.test.tsx`, add alongside the existing `vi.mock` calls (e.g. next to the `@/app/actions/ownerActions` mock):

```tsx
vi.mock('@/app/actions/usageActions', () => ({
  getMonthlyUsage: vi.fn().mockResolvedValue({ success: false }),
}));
```

(`success: false` → banner renders nothing → every existing assertion is unaffected.)

- [ ] **Step 7: Run dashboard suites — expect PASS**

Run: `npx vitest run src/tests/unit/components/PlanUsageBanner.test.tsx src/tests/unit/components/OwnerDashboardClient.test.tsx src/tests/unit/components/OwnerDashboard.timer.test.tsx src/tests/unit/components/MergeAlertDashboard.test.tsx`
Expected: all pass, no snapshot/assertion changes needed.

- [ ] **Step 8: Commit**

```bash
git add src/components/owner/PlanUsageBanner.tsx src/components/owner/OwnerDashboardClient.tsx src/tests/unit/components/
git commit -m "feat(ui): plan usage banner on owner dashboard (advisory, silent on failure)"
```

---

### Task 5: `/admin/plan` page (plan card + UPI statement + renewal notice)

**Files:**
- Create: `src/components/owner/PlanUsagePanel.tsx`
- Create: `src/app/admin/plan/page.tsx`
- Modify: `src/app/admin/layout.tsx` (add `CreditCard` to lucide import lines 7-24; add nav item after `Offers` at current line 300)
- Test: `src/tests/unit/components/PlanUsagePanel.test.tsx`

**Interfaces:**
- Consumes: `getMonthlyUsage()`, `MonthlyUsageData` (Task 3), `getIstBillingMonthLabel()` (Task 2).
- Produces: route `/admin/plan` (behind existing admin auth in `admin/layout.tsx`).

- [ ] **Step 1: Write failing test `src/tests/unit/components/PlanUsagePanel.test.tsx`**

```tsx
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ getMonthlyUsage: vi.fn() }));

vi.mock('@/app/actions/usageActions', () => ({ getMonthlyUsage: mocks.getMonthlyUsage }));

import PlanUsagePanel from '@/components/owner/PlanUsagePanel';

const baseData = {
  ordersUsed: 312,
  planId: 'starter',
  planName: 'Starter',
  priceINR: 999,
  includedOrders: 250,
  unlimited: false,
  overageOrders: 62,
  overageChargeINR: 155,
  priceLocked: false,
  planExpiry: '2027-03-31',
  licenseState: 'active' as const,
  daysUntilExpiry: 200,
  istDay: 15,
  istDaysInMonth: 30,
};

describe('PlanUsagePanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows plan card with price and included orders', async () => {
    mocks.getMonthlyUsage.mockResolvedValue({ success: true, data: baseData });
    render(<PlanUsagePanel />);
    expect(await screen.findByText('Starter')).toBeInTheDocument();
    expect(screen.getByText(/₹999 \/ month/)).toBeInTheDocument();
    expect(screen.getByText(/250 orders included/)).toBeInTheDocument();
  });

  it('shows usage + over-plan line', async () => {
    mocks.getMonthlyUsage.mockResolvedValue({ success: true, data: baseData });
    render(<PlanUsagePanel />);
    expect(await screen.findByText('312 / 250')).toBeInTheDocument();
    expect(screen.getByText(/62 over plan \(₹155\)/)).toBeInTheDocument();
  });

  it('shows UPI statement: 999 + 155 = 1154', async () => {
    mocks.getMonthlyUsage.mockResolvedValue({ success: true, data: baseData });
    render(<PlanUsagePanel />);
    expect(await screen.findByText('Total due — ₹1154')).toBeInTheDocument();
    expect(screen.getByText(/Extra orders — 62 × ₹2.50 = ₹155/)).toBeInTheDocument();
  });

  it('shows founding-member price lock when priceLocked', async () => {
    mocks.getMonthlyUsage.mockResolvedValue({
      success: true,
      data: { ...baseData, priceLocked: true },
    });
    render(<PlanUsagePanel />);
    expect(await screen.findByText(/price locked/i)).toBeInTheDocument();
  });

  it('shows renewal notice within 3 days', async () => {
    mocks.getMonthlyUsage.mockResolvedValue({
      success: true,
      data: { ...baseData, daysUntilExpiry: 2 },
    });
    render(<PlanUsagePanel />);
    expect(await screen.findByText(/Renewal due in 2 days/)).toBeInTheDocument();
  });

  it('hides statement for legacy (no price) but still shows usage', async () => {
    mocks.getMonthlyUsage.mockResolvedValue({
      success: true,
      data: {
        ...baseData,
        planId: null,
        planName: 'Legacy',
        priceINR: null,
        includedOrders: null,
        unlimited: true,
        overageOrders: 0,
        overageChargeINR: 0,
      },
    });
    render(<PlanUsagePanel />);
    expect(await screen.findByText(/orders this month/)).toBeInTheDocument();
    expect(screen.queryByText(/Total due/)).not.toBeInTheDocument();
  });

  it('shows friendly failure state when usage is unavailable', async () => {
    mocks.getMonthlyUsage.mockResolvedValue({ success: false, error: 'x' });
    render(<PlanUsagePanel />);
    expect(await screen.findByText(/Usage unavailable/)).toBeInTheDocument();
  });

  it('shows Pro fair-use line (credit-system.md Rule 4)', async () => {
    mocks.getMonthlyUsage.mockResolvedValue({
      success: true,
      data: {
        ...baseData,
        planId: 'pro',
        planName: 'Pro',
        priceINR: 6999,
        includedOrders: null,
        unlimited: true,
        overageOrders: 0,
        overageChargeINR: 0,
      },
    });
    render(<PlanUsagePanel />);
    expect(await screen.findByText(/Unlimited orders \(fair use 10,000\/mo\)/)).toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run — expect FAIL**

Run: `npx vitest run src/tests/unit/components/PlanUsagePanel.test.tsx`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `src/components/owner/PlanUsagePanel.tsx`**

```tsx
'use client';

import { useEffect, useState } from 'react';
import { getMonthlyUsage, type MonthlyUsageData } from '@/app/actions/usageActions';
import { getIstBillingMonthLabel } from '@/lib/plans';

export default function PlanUsagePanel() {
  const [usage, setUsage] = useState<MonthlyUsageData | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    getMonthlyUsage()
      .then((res) => {
        if (!live) return;
        if (res.success && res.data) setUsage(res.data);
        else setFailed(true);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, []);

  if (failed) {
    return (
      <p className="text-sm font-bold text-slate-400">
        Usage unavailable right now. Refresh to retry.
      </p>
    );
  }
  if (!usage) {
    return <p className="text-sm font-bold text-slate-400">Loading plan…</p>;
  }

  const monthLabel = getIstBillingMonthLabel();
  const renewalSoon = usage.daysUntilExpiry !== null && usage.daysUntilExpiry <= 3;
  const inGrace = usage.licenseState === 'grace';
  const totalDue = usage.priceINR !== null ? usage.priceINR + usage.overageChargeINR : null;

  return (
    <div className="space-y-6 max-w-3xl" data-testid="plan-usage-panel">
      <h1 className="text-3xl font-black tracking-tight text-slate-900">My Plan</h1>

      {/* Plan card */}
      <section
        data-testid="plan-card"
        className="bg-white border border-slate-200 rounded-[2rem] p-6"
      >
        <p className="text-xs font-black uppercase tracking-[0.2em] text-slate-400">
          Current plan
        </p>
        <p className="text-2xl font-black text-slate-900 mt-1">{usage.planName}</p>
        <p className="text-sm font-semibold text-slate-500 mt-1">
          {usage.priceINR !== null ? `₹${usage.priceINR} / month` : 'Custom pricing'}
          {' · '}
          {usage.unlimited
            ? usage.planId === 'pro'
              ? 'Unlimited orders (fair use 10,000/mo)'
              : 'Unlimited orders'
            : `${usage.includedOrders} orders included`}
        </p>
        {usage.priceLocked && (
          <p className="mt-3 text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-100 rounded-2xl px-3 py-1 inline-block">
            {`Founding member — price locked at ₹${usage.priceINR}/month`}
          </p>
        )}
      </section>

      {/* Usage card */}
      <section
        data-testid="usage-card"
        className="bg-white border border-slate-200 rounded-[2rem] p-6"
      >
        <p className="text-xs font-black uppercase tracking-[0.2em] text-slate-400">
          This billing month
        </p>
        <p className="text-3xl font-black text-slate-900 mt-1">
          {usage.unlimited
            ? `${usage.ordersUsed} orders this month`
            : `${usage.ordersUsed} / ${usage.includedOrders}`}
        </p>
        {!usage.unlimited && (
          <p className="text-xs font-black uppercase tracking-[0.2em] text-slate-400">
            orders this month
          </p>
        )}
        {usage.overageOrders > 0 && (
          <p className="text-sm font-bold text-amber-600 mt-2">
            {`${usage.ordersUsed} orders — ${usage.overageOrders} over plan (₹${usage.overageChargeINR})`}
          </p>
        )}
        <p className="text-sm font-semibold text-slate-400 mt-2">
          {`Day ${usage.istDay} of ${usage.istDaysInMonth} · ${monthLabel}`}
        </p>
      </section>

      {/* Statement card — manual UPI, only when the plan price is known */}
      {usage.priceINR !== null && (
        <section
          data-testid="statement-card"
          className="bg-white border border-slate-200 rounded-[2rem] p-6"
        >
          <p className="text-xs font-black uppercase tracking-[0.2em] text-slate-400">
            {`${monthLabel} statement — pay by manual UPI`}
          </p>
          <ul className="mt-3 text-sm font-semibold text-slate-600 space-y-1">
            <li>{`Plan — ₹${usage.priceINR}`}</li>
            <li>{`Extra orders — ${usage.overageOrders} × ₹2.50 = ₹${usage.overageChargeINR}`}</li>
            <li className="text-base font-black text-slate-900">
              {`Total due — ₹${totalDue}`}
            </li>
          </ul>
          <p className="text-xs font-bold text-slate-400 mt-3">
            You are never blocked for extra orders — extra orders at just ₹2.50 each.
          </p>
        </section>
      )}

      {/* Renewal notice */}
      {renewalSoon && (
        <p
          data-testid="renewal-notice"
          className="text-sm font-bold text-amber-700 bg-amber-50 border border-amber-100 rounded-2xl px-4 py-3"
        >
          {inGrace
            ? `Plan expired — inside the grace period. ${usage.priceINR !== null ? `Pay ₹${usage.priceINR} now to restore services.` : 'Contact platform to renew.'}`
            : `Renewal due in ${usage.daysUntilExpiry} ${usage.daysUntilExpiry === 1 ? 'day' : 'days'} — ${usage.priceINR !== null ? `pay ₹${usage.priceINR} to keep the menu online.` : 'contact platform to renew.'}`}
        </p>
      )}
    </div>
  );
}
```

- [ ] **Step 4: Create `src/app/admin/plan/page.tsx`**

```tsx
import PlanUsagePanel from '@/components/owner/PlanUsagePanel';

export default function PlanPage() {
  return <PlanUsagePanel />;
}
```

- [ ] **Step 5: Add nav entry in `src/app/admin/layout.tsx`**

Add `CreditCard` to the lucide-react import (lines 7-24):

```tsx
  Tag,
  Bike,
  CreditCard
} from 'lucide-react';
```

Add after the `Offers` nav item (current line 300):

```tsx
  { name: 'My Plan', icon: CreditCard, href: '/admin/plan' },
```

- [ ] **Step 6: Run panel + layout tests — expect PASS**

Run: `npx vitest run src/tests/unit/components/PlanUsagePanel.test.tsx src/tests/unit/components/AdminLayout.test.tsx`
Expected: all pass (AdminLayout test has no nav-count assertions — verified).

- [ ] **Step 7: Commit**

```bash
git add src/components/owner/PlanUsagePanel.tsx src/app/admin/plan/ src/app/admin/layout.tsx src/tests/unit/components/PlanUsagePanel.test.tsx
git commit -m "feat(ui): /admin/plan page — plan card, usage meter, UPI statement, renewal notice"
```

---

### Task 6: Never-block source guard + docs

**Files:**
- Create: `src/tests/unit/actions/quota-no-gate.test.ts`
- Modify: `todo.md` (check off quota tasks actually completed by Tasks 1-5)

**Interfaces:**
- Consumes: nothing (source-regex guard, same style as `src/tests/unit/migrations/lockClientPrivileges.test.ts`).
- Produces: hard gate — future PRs that wire quota into ordering fail CI.

- [ ] **Step 1: Write `src/tests/unit/actions/quota-no-gate.test.ts`**

```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8');

describe('quota never gates order placement (credit-system.md Rule 1)', () => {
  it('orderActions.ts has no quota/usage/plan references', () => {
    const src = read('src/app/actions/orderActions.ts');
    expect(src).not.toMatch(/getMonthlyUsage|usageActions|included_orders|overage|plan_id/);
  });

  it('CheckoutForm.tsx has no quota/usage references', () => {
    const src = read('src/components/CheckoutForm.tsx');
    expect(src).not.toMatch(/getMonthlyUsage|usageActions|included_orders/);
  });

  it('orderActions.ts never imports the usage module', () => {
    const src = read('src/app/actions/orderActions.ts');
    expect(src).not.toMatch(/from ['"]@\/app\/actions\/usageActions['"]/);
  });
});
```

- [ ] **Step 2: Run — expect PASS (guard proves current code is clean)**

Run: `npx vitest run src/tests/unit/actions/quota-no-gate.test.ts`
Expected: PASS. If FAIL, someone already wired a gate — stop and remove it (violates Global Constraints).

- [ ] **Step 3: Check off completed tasks in `todo.md`**

In the `# TODO — Order Quota + Plans` section, mark `[x]` for every item completed by this plan:

- §1 Usage metering: all 3 (derive decision = derive from `orders`; `getMonthlyUsage()`; fallback-not-gating)
- §2 Plan field: all 3 (license payload fields; backward compat; static catalog)
- §3 Owner UI: banner ✓, overage state ✓, plan page ✓, billing month progress ✓ (all 4)
- §4 Renewal: expiry-single-block ✓ (pre-existing, verified), grace notice ✓; plan-change = manual SQL documented in DEPLOY-CHECKLIST (leave this line `[ ]` with note "manual op — see DEPLOY-CHECKLIST Plan/Quota section")
- §5 Billing statement: both ✓
- §6 Tests: both ✓ (Task 2/3 unit tests + Task 6 no-gate test); final build/test/lint = Task 7

- [ ] **Step 4: Commit**

```bash
git add src/tests/unit/actions/quota-no-gate.test.ts todo.md
git commit -m "test(gate): source guard — quota can never gate orders; check off quota spec tasks"
```

---

### Task 7: Full verification

**Files:** none (commands only).

- [ ] **Step 1: Lint + types**

Run: `npm run lint`
Expected: exit 0 (pre-existing warnings OK; 0 errors).

- [ ] **Step 2: Full unit suite**

Run: `npm run test`
Expected: all pass (baseline before this plan: 1231 passed / 12 skipped — expect ≥ that plus new tests, 0 failures).

- [ ] **Step 3: Build**

Run: `npm run build`
Expected: succeeds (catches `'use server'` export violations, route/type errors).

- [ ] **Step 4: Commit any fixes + push**

```bash
git add -A
git commit -m "chore(gate): green build/test/lint for order-quota plan"
git push origin fix/known-bugs-round-2
```

If any step fails: fix the root cause (never weaken assertions, never skip tests), re-run, commit.

---

## Post-plan manual ops (not code — owner does these)

1. Run `docs/central-license-plan-fields.sql` on the **central** license Supabase project.
2. Assign `plan_id`/`included_orders` per restaurant (commented UPDATE in that SQL).
3. Verify on dashboard: `/admin/orders` shows meter, `/admin/plan` shows statement.
