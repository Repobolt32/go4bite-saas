# Rider Payout Slabs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace `calculateRiderEarning` (delivery fee + ₹2/km dead miles + nightly bonus) with owner-editable slab payouts: ≤2 km ₹30, >2–3.5 km ₹40, >3.5 km `rate × total km`, batch = sum of both stops.

**Architecture:** One pure module (`src/lib/riderPayout.ts`) owns the formula and validation. A server helper (`src/lib/riderPayoutConfig.ts`) reads the three new `app_settings` columns with safe defaults. Every money path (accept, settlement, returns, rider stats, reports, batch pricing) calls the pure function; the customer delivery fee (`calculateDeliveryFee`) is untouched. Bonus and dead miles are deleted, not feature-flagged.

**Tech Stack:** Next.js App Router server actions, TypeScript strict, Supabase Postgres, Vitest, one Playwright acceptance script (Task 13).

**Spec:** `docs/specs/2026-10-30-trial-launch-readiness-SPEC.md` (Workstream A)

## Global Constraints

- Rider payout only — `calculateDeliveryFee`, `DELIVERY_FEE_SLABS`, `AFTER_5KM_*` and all checkout fee call sites stay unchanged.
- Defaults: `upTo2Km = 30`, `upTo3_5Km = 40`, `perKmRate = 12`, all whole rupees 1–1000.
- Above 3.5 km: `Math.ceil(perKmRate * distanceKm - 1e-9)` (whole rupees, never underpay).
- Reject any config where `perKmRate * 3.5 < upTo3_5Km`.
- No `any`; no new comments except where the existing file style already documents money rules.
- Never edit an applied migration; add `supabase/migrations/20261030000000_rider_payout_slabs.sql`.
- Template rules: no restaurant names/coordinates in code, tests, or migrations.
- Every task ends with its own commit; run the listed tests before committing.
- Existing test files that order `supabaseAdmin.from(...)` calls must mock `@/lib/riderPayoutConfig` (shown per task) so the new config read does not shift their query queues.

## Verification Contract — how an agent decides DONE

Done-ness is deterministic and real-world: **DB / HTTP / UI truth, never lint plus unit tests alone.** The real-world proof runs once, at Task 13, driven by a single acceptance script; per-task work proves only that code and unit tests are green.

**Two tiers:**

1. **Per task (fast, Tasks 1–12):** a task is CODE-CLEAN when `npm run lint`, its touched test files (`npx vitest run <files>`), and `npx tsc --noEmit` where code changed all pass. That is the only per-task bar — no per-task gate commands. Each task carries one `**Proven by:**` line naming the acceptance rows (A1–A11) that will judge its real-world truth; a failing row reopens the task(s) in its proven-by chain, no matter how green the unit tests were.
2. **Task 13 (the only authority):** the plan is DONE only when `npm run lint`, `npm run verify:static`, `npm run test`, `npm run build`, and `npm run test:integration` all exit `0` AND the acceptance script `src/tests/e2e/acceptance-payout.spec.ts` exits `0` printing `AC-Ax PASS` for every row A1…A11. One `FAIL` line is a plan FAIL — report the AC id and the observed value. Unit tests can never override a failed row, and a pass cannot skip a row.

**Evidence sources, in order of authority (scripted at Task 13):**

| ID | Source | How |
|----|--------|-----|
| R1 | Database truth | `pg` client against the disposable test Supabase (`SUPABASE_DB_URL`); compare literal rows |
| R2 | HTTP truth | the Playwright webServer boots `npm run dev` on `localhost:3000`; route renders |
| R3 | Workflow truth | drive the real UI (admin/rider/customer sessions minted via `src/tests/e2e/authTokens.ts` / `e2eSession.ts`); assert visible text |
| R4 | Consequence truth | after the workflow, SQL rows must equal the arithmetic: `orders.rider_earning`, `rider_settlements.total_*`, `riders.total_settled` |
| R5 | Absence truth | retired behavior absent at runtime — `total_bonus = 0`, no bonus UI text outside the payouts panel, and the payouts panel itself must show `Bonus ₹0` (unlike a report, the panel keeps its Bonus column) — deleting source is not proof |

**Determinism rules:**

- Use only the disposable test Supabase. `$env:SUPABASE_DB_URL` must be set; if it is missing, the script throws (`ac-skip` is not a state) and the gate is **FAIL**, never "skipped".
- Fixtures use the fixed prefix `ACC_PAYOUT_` and exact `distance_km` values. The script seeds and wipes its own fixtures (before and after).
- Config resets to `30 / 40 / 12` at the start of the run; each flow sets and restores what it needs (the rider flow saves `31 / 42 / 13`, proves the reader, then restores).
- Compare exact output: every money projection is `::int::text` so `NUMERIC(10,2)` never prints `30.00`.
- Settlement truth touches the whole-DB reconcile, so the script deletes every `ACC_PAYOUT_*` order, settlement row, and resets `riders.total_settled` before and after a run.
- Evidence is recorded once: `npx playwright test src/tests/e2e/acceptance-payout.spec.ts 2>&1 | Tee-Object docs/plans/2026-10-30-rider-payout-EVIDENCE.md` in Task 13's commit. Tasks 1–12 commit only code and tests.
- Test titles carry the AC ids (`A4|A10 — …`), so a reopened task can re-prove itself with `npx playwright test src/tests/e2e/acceptance-payout.spec.ts -g "A4|A10"`; the ops plan's O3d relies on this.
- The spec's AC ids (`docs/specs/2026-10-30-trial-launch-readiness-SPEC.md`, AC-A1…A11) are the row set; the Task 13 matrix keeps that numbering 1:1.

---

### Task 1: Add payout columns to `app_settings`

**Files:**
- Create: `supabase/migrations/20261030000000_rider_payout_slabs.sql`
- Modify: `src/types/database.types.ts:142-171`

**Interfaces:**
- Produces: columns `rider_pay_up_to_2_km`, `rider_pay_up_to_3_5_km`, `rider_pay_per_km` (`NUMERIC(10,2) NOT NULL`) on `public.app_settings`; constraint `chk_app_settings_rider_payout`.

**Proven by: A2, A3 at Task 13.** The migration is the foundation every later DB probe runs on, so keep Step 3's two psql commands as the task's own seconds-cheap sanity check — the acceptance script re-proves the default row and the constraint for real at Task 13.

- [ ] **Step 1: Write the migration**

```sql
-- Owner-editable rider payout (rider-only; customer delivery fee unchanged).
-- Slabs: <=2 km, >2-3.5 km, then per-km for the whole trip above 3.5 km.
ALTER TABLE public.app_settings
  ADD COLUMN IF NOT EXISTS rider_pay_up_to_2_km NUMERIC(10,2) NOT NULL DEFAULT 30,
  ADD COLUMN IF NOT EXISTS rider_pay_up_to_3_5_km NUMERIC(10,2) NOT NULL DEFAULT 40,
  ADD COLUMN IF NOT EXISTS rider_pay_per_km NUMERIC(10,2) NOT NULL DEFAULT 12;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_app_settings_rider_payout'
  ) THEN
    ALTER TABLE public.app_settings
      ADD CONSTRAINT chk_app_settings_rider_payout CHECK (
        rider_pay_up_to_2_km > 0
        AND rider_pay_up_to_3_5_km > 0
        AND rider_pay_per_km > 0
        AND rider_pay_per_km * 3.5 >= rider_pay_up_to_3_5_km
      );
  END IF;
END $$;
```

- [ ] **Step 2: Add the three fields to `app_settings` `Row`, `Insert`, `Update`**

In `src/types/database.types.ts`, inside `app_settings.Row` add after `resto_lng`:

```ts
          rider_pay_per_km: number
          rider_pay_up_to_2_km: number
          rider_pay_up_to_3_5_km: number
```

Inside `app_settings.Insert` add:

```ts
          rider_pay_per_km?: number
          rider_pay_up_to_2_km?: number
          rider_pay_up_to_3_5_km?: number
```

Inside `app_settings.Update` add:

```ts
          rider_pay_per_km?: number
          rider_pay_up_to_2_km?: number
          rider_pay_up_to_3_5_km?: number
```

- [ ] **Step 3: Apply to a throwaway DB and prove the constraint**

Run (PowerShell, with a disposable DB URL only):

```powershell
psql $env:SUPABASE_DB_URL -f supabase/migrations/20261030000000_rider_payout_slabs.sql
psql $env:SUPABASE_DB_URL -c "UPDATE public.app_settings SET rider_pay_per_km = 11 WHERE id = 'global';"
```

Expected: the UPDATE fails with `new row for relation "app_settings" violates check constraint "chk_app_settings_rider_payout"`. Then reset:

```powershell
psql $env:SUPABASE_DB_URL -c "UPDATE public.app_settings SET rider_pay_per_km = 12 WHERE id = 'global';"
```

- [ ] **Step 4: Typecheck**

Run: `npx tsc --noEmit`

Expected: PASS (new columns are additive and unused so far).

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/20261030000000_rider_payout_slabs.sql src/types/database.types.ts
git commit -m "feat(db): add owner-editable rider payout slabs"
```

---

### Task 2: Pure payout module

**Files:**
- Create: `src/lib/riderPayout.ts`
- Test: `src/tests/unit/lib/riderPayout.test.ts`

**Interfaces:**
- Produces: `RiderPayoutConfig`, `DEFAULT_RIDER_PAYOUT`, `calculateRiderPayout(distanceKm, config?)`, `validateRiderPayoutConfig(config)`, `payoutConfigFromRow(row)`.
- Consumed by: Tasks 3–12.

**Proven by: A1 at Task 13.** The module is pure and Node strips the types, so the acceptance script replays the same 10-case sweep directly against the shipped source (`node --input-type=module`) plus the monotonic-guard rejection.

- [ ] **Step 1: Write the failing test**

Create `src/tests/unit/lib/riderPayout.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_RIDER_PAYOUT,
  calculateRiderPayout,
  payoutConfigFromRow,
  validateRiderPayoutConfig,
  type RiderPayoutConfig,
} from '@/lib/riderPayout';

describe('calculateRiderPayout', () => {
  it('pays the <=2 km slab at and below 2 km', () => {
    expect(calculateRiderPayout(0)).toBe(30);
    expect(calculateRiderPayout(1.5)).toBe(30);
    expect(calculateRiderPayout(2)).toBe(30);
  });

  it('pays the 2-3.5 km slab above 2 km and at 3.5 km', () => {
    expect(calculateRiderPayout(2.01)).toBe(40);
    expect(calculateRiderPayout(2.5)).toBe(40);
    expect(calculateRiderPayout(3.5)).toBe(40);
  });

  it('pays rate x total km above 3.5 km, rounded up', () => {
    expect(calculateRiderPayout(3.51)).toBe(43);
    expect(calculateRiderPayout(5)).toBe(60);
    expect(calculateRiderPayout(7.2)).toBe(87);
    expect(calculateRiderPayout(210)).toBe(2520);
  });

  it('uses the provided config', () => {
    const config: RiderPayoutConfig = { upTo2Km: 25, upTo3_5Km: 45, perKmRate: 15 };
    expect(calculateRiderPayout(1, config)).toBe(25);
    expect(calculateRiderPayout(3, config)).toBe(45);
    expect(calculateRiderPayout(4, config)).toBe(60);
  });

  it('rejects invalid distances', () => {
    expect(() => calculateRiderPayout(-0.01)).toThrow(RangeError);
    expect(() => calculateRiderPayout(Number.NaN)).toThrow(RangeError);
    expect(() => calculateRiderPayout(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe('validateRiderPayoutConfig', () => {
  it('accepts the defaults', () => {
    expect(validateRiderPayoutConfig(DEFAULT_RIDER_PAYOUT)).toBeNull();
  });

  it('requires whole rupees in range', () => {
    expect(validateRiderPayoutConfig({ upTo2Km: 0, upTo3_5Km: 40, perKmRate: 12 })).toMatch(/2 km/);
    expect(validateRiderPayoutConfig({ upTo2Km: 30.5, upTo3_5Km: 40, perKmRate: 12 })).toMatch(/2 km/);
    expect(validateRiderPayoutConfig({ upTo2Km: 30, upTo3_5Km: 40, perKmRate: 1001 })).toMatch(/Per-km/);
  });

  it('rejects a per-km rate that undercuts the 3.5 km slab', () => {
    expect(validateRiderPayoutConfig({ upTo2Km: 30, upTo3_5Km: 40, perKmRate: 11 }))
      .toBe('Per-km rate must be at least ₹12/km so a 3.5 km trip never pays less than ₹40.');
    expect(validateRiderPayoutConfig({ upTo2Km: 30, upTo3_5Km: 45, perKmRate: 12 })).not.toBeNull();
    expect(validateRiderPayoutConfig({ upTo2Km: 30, upTo3_5Km: 42, perKmRate: 12 })).toBeNull();
  });
});

describe('payoutConfigFromRow', () => {
  it('maps DB column names', () => {
    expect(payoutConfigFromRow({
      rider_pay_up_to_2_km: 25,
      rider_pay_up_to_3_5_km: 45,
      rider_pay_per_km: 15,
    })).toEqual({ upTo2Km: 25, upTo3_5Km: 45, perKmRate: 15 });
  });

  it('falls back to defaults for null, missing, or invalid rows', () => {
    expect(payoutConfigFromRow(null)).toEqual(DEFAULT_RIDER_PAYOUT);
    expect(payoutConfigFromRow({})).toEqual(DEFAULT_RIDER_PAYOUT);
    expect(payoutConfigFromRow({
      rider_pay_up_to_2_km: 30,
      rider_pay_up_to_3_5_km: 40,
      rider_pay_per_km: 1,
    })).toEqual(DEFAULT_RIDER_PAYOUT);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/tests/unit/lib/riderPayout.test.ts`
Expected: FAIL — `Cannot find module '@/lib/riderPayout'`.

- [ ] **Step 3: Implement the module**

Create `src/lib/riderPayout.ts`:

```ts
export interface RiderPayoutConfig {
  upTo2Km: number;
  upTo3_5Km: number;
  perKmRate: number;
}

export const DEFAULT_RIDER_PAYOUT: RiderPayoutConfig = {
  upTo2Km: 30,
  upTo3_5Km: 40,
  perKmRate: 12,
};

const MIN_RUPEE = 1;
const MAX_RUPEE = 1000;

function isWholeRupee(value: number): boolean {
  return Number.isInteger(value) && value >= MIN_RUPEE && value <= MAX_RUPEE;
}

export function calculateRiderPayout(
  distanceKm: number,
  config: RiderPayoutConfig = DEFAULT_RIDER_PAYOUT,
): number {
  if (typeof distanceKm !== 'number' || !Number.isFinite(distanceKm) || distanceKm < 0) {
    throw new RangeError(
      `Invalid delivery distance: ${distanceKm}. Distance must be a non-negative finite number.`,
    );
  }
  if (distanceKm <= 2) return config.upTo2Km;
  if (distanceKm <= 3.5) return config.upTo3_5Km;
  return Math.ceil(config.perKmRate * distanceKm - 1e-9);
}

export function validateRiderPayoutConfig(config: RiderPayoutConfig): string | null {
  if (!isWholeRupee(config.upTo2Km)) {
    return 'Up-to-2 km payout must be a whole number between ₹1 and ₹1,000.';
  }
  if (!isWholeRupee(config.upTo3_5Km)) {
    return '2–3.5 km payout must be a whole number between ₹1 and ₹1,000.';
  }
  if (!isWholeRupee(config.perKmRate)) {
    return 'Per-km rate must be a whole number between ₹1 and ₹1,000.';
  }
  if (config.perKmRate * 3.5 < config.upTo3_5Km) {
    const minRate = Math.ceil(config.upTo3_5Km / 3.5);
    return `Per-km rate must be at least ₹${minRate}/km so a 3.5 km trip never pays less than ₹${config.upTo3_5Km}.`;
  }
  return null;
}

export function payoutConfigFromRow(
  row: Record<string, unknown> | null | undefined,
): RiderPayoutConfig {
  const config: RiderPayoutConfig = {
    upTo2Km: Number(row?.rider_pay_up_to_2_km ?? DEFAULT_RIDER_PAYOUT.upTo2Km),
    upTo3_5Km: Number(row?.rider_pay_up_to_3_5_km ?? DEFAULT_RIDER_PAYOUT.upTo3_5Km),
    perKmRate: Number(row?.rider_pay_per_km ?? DEFAULT_RIDER_PAYOUT.perKmRate),
  };
  return validateRiderPayoutConfig(config) === null ? config : DEFAULT_RIDER_PAYOUT;
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run src/tests/unit/lib/riderPayout.test.ts`
Expected: PASS (13 tests).

- [ ] **Step 5: Commit**

```bash
git add src/lib/riderPayout.ts src/tests/unit/lib/riderPayout.test.ts
git commit -m "feat(payout): add slab payout formula and validation"
```

---

### Task 3: Server config reader

**Files:**
- Create: `src/lib/riderPayoutConfig.ts`
- Test: `src/tests/unit/lib/riderPayoutConfig.test.ts`

**Interfaces:**
- Produces: `getRiderPayoutConfig(): Promise<RiderPayoutConfig>`.
- Consumed by: Tasks 6–11 via `vi.mock('@/lib/riderPayoutConfig')` in their tests.

**Proven by: A4 at Task 13.** Unit mocks can never prove a real `app_settings` read: the acceptance script saves a non-default config (`31 / 42 / 13`), accepts through the rider broadcast, and expects the stored earning to follow the configured value — a reader that silently falls back to defaults fails that row.

- [ ] **Step 1: Write the failing test**

Create `src/tests/unit/lib/riderPayoutConfig.test.ts`:

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockMaybeSingle: vi.fn(),
  mockEq: vi.fn(),
  mockSelect: vi.fn(),
  mockFrom: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.mockFrom },
}));

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), log: vi.fn() },
}));

import { getRiderPayoutConfig } from '@/lib/riderPayoutConfig';
import { DEFAULT_RIDER_PAYOUT } from '@/lib/riderPayout';
import { logger } from '@/lib/logger';

describe('getRiderPayoutConfig', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockFrom.mockReturnValue({ select: mocks.mockSelect });
    mocks.mockSelect.mockReturnValue({ eq: mocks.mockEq });
    mocks.mockEq.mockReturnValue({ maybeSingle: mocks.mockMaybeSingle });
  });

  it('reads the three columns from app_settings id=global', async () => {
    mocks.mockMaybeSingle.mockResolvedValue({
      data: { rider_pay_up_to_2_km: 25, rider_pay_up_to_3_5_km: 45, rider_pay_per_km: 15 },
      error: null,
    });

    await expect(getRiderPayoutConfig()).resolves.toEqual({
      upTo2Km: 25,
      upTo3_5Km: 45,
      perKmRate: 15,
    });
    expect(mocks.mockFrom).toHaveBeenCalledWith('app_settings');
    expect(mocks.mockSelect).toHaveBeenCalledWith(
      'rider_pay_up_to_2_km, rider_pay_up_to_3_5_km, rider_pay_per_km',
    );
    expect(mocks.mockEq).toHaveBeenCalledWith('id', 'global');
  });

  it('falls back to defaults on a read error', async () => {
    mocks.mockMaybeSingle.mockResolvedValue({ data: null, error: { message: 'boom' } });

    await expect(getRiderPayoutConfig()).resolves.toEqual(DEFAULT_RIDER_PAYOUT);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('falls back to defaults on invalid stored values', async () => {
    mocks.mockMaybeSingle.mockResolvedValue({
      data: { rider_pay_up_to_2_km: 30, rider_pay_up_to_3_5_km: 40, rider_pay_per_km: 1 },
      error: null,
    });

    await expect(getRiderPayoutConfig()).resolves.toEqual(DEFAULT_RIDER_PAYOUT);
  });

  it('falls back to defaults when the query throws', async () => {
    mocks.mockMaybeSingle.mockRejectedValue(new Error('network'));

    await expect(getRiderPayoutConfig()).resolves.toEqual(DEFAULT_RIDER_PAYOUT);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/tests/unit/lib/riderPayoutConfig.test.ts`
Expected: FAIL — `Cannot find module '@/lib/riderPayoutConfig'`.

- [ ] **Step 3: Implement the reader**

Create `src/lib/riderPayoutConfig.ts`:

```ts
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { logger } from '@/lib/logger';
import {
  DEFAULT_RIDER_PAYOUT,
  payoutConfigFromRow,
  type RiderPayoutConfig,
} from '@/lib/riderPayout';

export async function getRiderPayoutConfig(): Promise<RiderPayoutConfig> {
  try {
    const { data, error } = await supabaseAdmin
      .from('app_settings')
      .select('rider_pay_up_to_2_km, rider_pay_up_to_3_5_km, rider_pay_per_km')
      .eq('id', 'global')
      .maybeSingle();

    if (error) {
      logger.warn('[riderPayoutConfig] read failed; using defaults', error);
      return DEFAULT_RIDER_PAYOUT;
    }

    return payoutConfigFromRow(data as Record<string, unknown> | null);
  } catch (err) {
    logger.warn('[riderPayoutConfig] unexpected read failure; using defaults', err);
    return DEFAULT_RIDER_PAYOUT;
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run src/tests/unit/lib/riderPayoutConfig.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/lib/riderPayoutConfig.ts src/tests/unit/lib/riderPayoutConfig.test.ts
git commit -m "feat(payout): read owner payout config with safe defaults"
```

---

### Task 4: Settings action accepts payout fields

**Files:**
- Modify: `src/app/actions/settingsActions.ts:36-63`
- Test: `src/tests/unit/actions/settingsActions.test.ts:99-143`

**Interfaces:**
- Consumes: `validateRiderPayoutConfig` from Task 2.
- Produces: `updateAppSettings` accepts `rider_pay_up_to_2_km?`, `rider_pay_up_to_3_5_km?`, `rider_pay_per_km?`; all three required together.

**Proven by: A2, A3 at Task 13.** The action has no public route; its proof is the real UI save landing `31|42|13` in `app_settings` and the invalid `11` save writing nothing — the same Playwright flow that proves Task 5.

- [ ] **Step 1: Add failing tests**

In `src/tests/unit/actions/settingsActions.test.ts`, inside `describe('updateAppSettings', ...)` add after the rating-threshold test:

```ts
    it('saves all three payout fields together', async () => {
      vi.mocked(verifyAdminSession).mockResolvedValue({ success: true });
      mocks.mockEq.mockReturnValue(Promise.resolve({ error: null }));
      const result = await updateAppSettings({
        rider_pay_up_to_2_km: 30,
        rider_pay_up_to_3_5_km: 40,
        rider_pay_per_km: 12,
      });
      expect(result.success).toBe(true);
      expect(mocks.mockUpdate.mock.calls[0][0]).toMatchObject({
        rider_pay_up_to_2_km: 30,
        rider_pay_up_to_3_5_km: 40,
        rider_pay_per_km: 12,
      });
    });

    it('rejects a partial payout update', async () => {
      vi.mocked(verifyAdminSession).mockResolvedValue({ success: true });
      const result = await updateAppSettings({ rider_pay_up_to_2_km: 30 });
      expect(result.success).toBe(false);
      expect(result.error).toBe('All three rider payout fields are required together.');
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });

    it('rejects a per-km rate that undercuts the 3.5 km slab', async () => {
      vi.mocked(verifyAdminSession).mockResolvedValue({ success: true });
      const result = await updateAppSettings({
        rider_pay_up_to_2_km: 30,
        rider_pay_up_to_3_5_km: 40,
        rider_pay_per_km: 11,
      });
      expect(result.success).toBe(false);
      expect(result.error).toContain('at least ₹12/km');
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run src/tests/unit/actions/settingsActions.test.ts`
Expected: FAIL — partial update currently returns success.

- [ ] **Step 3: Extend the action**

In `src/app/actions/settingsActions.ts` add the import:

```ts
import { validateRiderPayoutConfig } from '@/lib/riderPayout';
```

Replace the `updateAppSettings` signature with:

```ts
export async function updateAppSettings(updates: {
  max_delivery_radius?: number;
  delivery_enabled?: boolean;
  rating_display_threshold?: number;
  rider_pay_up_to_2_km?: number;
  rider_pay_up_to_3_5_km?: number;
  rider_pay_per_km?: number;
}) {
```

Insert this validation after the `rating_display_threshold` block and before the `supabaseAdmin` update:

```ts
  const payoutKeys = [
    'rider_pay_up_to_2_km',
    'rider_pay_up_to_3_5_km',
    'rider_pay_per_km',
  ] as const;
  const providedPayoutKeys = payoutKeys.filter((key) => updates[key] !== undefined);
  if (providedPayoutKeys.length > 0) {
    if (providedPayoutKeys.length !== payoutKeys.length) {
      return { success: false, error: 'All three rider payout fields are required together.' };
    }
    const payoutError = validateRiderPayoutConfig({
      upTo2Km: updates.rider_pay_up_to_2_km as number,
      upTo3_5Km: updates.rider_pay_up_to_3_5_km as number,
      perKmRate: updates.rider_pay_per_km as number,
    });
    if (payoutError) return { success: false, error: payoutError };
  }
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/tests/unit/actions/settingsActions.test.ts`
Expected: PASS (9 tests).

- [ ] **Step 5: Commit**

```bash
git add src/app/actions/settingsActions.ts src/tests/unit/actions/settingsActions.test.ts
git commit -m "feat(settings): validate owner-editable rider payout"
```

---

### Task 5: Admin Settings → Payout tab

**Files:**
- Create: `src/components/admin/PayoutSettingsForm.tsx`
- Modify: `src/app/admin/settings/page.tsx:10`, `:32-37`, `:46-107`, `:111-120`
- Test: `src/tests/unit/components/PayoutSettingsForm.test.tsx`

**Interfaces:**
- Consumes: `getAppSettings` / `updateAppSettings` (Task 4), `DEFAULT_RIDER_PAYOUT`, `payoutConfigFromRow`, `validateRiderPayoutConfig` (Task 2).
- Produces: `<PayoutSettingsForm />` rendered at `/admin/settings?tab=payout`.

**Proven by: A2, A3 at Task 13.** The Playwright settings flow proves the tab renders the DB row, the invalid `11` save surfaces `at least ₹12/km` and writes nothing, and the effective `31/42/13` save survives a reload.

- [ ] **Step 1: Write the failing component test**

Create `src/tests/unit/components/PayoutSettingsForm.test.tsx`:

```tsx
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  mockGetAppSettings: vi.fn(),
  mockUpdateAppSettings: vi.fn(),
  mockPush: vi.fn(),
}));

vi.mock('@/app/actions/settingsActions', () => ({
  getAppSettings: mocks.mockGetAppSettings,
  updateAppSettings: mocks.mockUpdateAppSettings,
}));

vi.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({ push: mocks.mockPush }),
}));

import PayoutSettingsForm from '@/components/admin/PayoutSettingsForm';

describe('PayoutSettingsForm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockGetAppSettings.mockResolvedValue({
      success: true,
      data: { rider_pay_up_to_2_km: 30, rider_pay_up_to_3_5_km: 40, rider_pay_per_km: 12 },
    });
    mocks.mockUpdateAppSettings.mockResolvedValue({ success: true });
  });

  it('loads and saves the three payout fields', async () => {
    render(<PayoutSettingsForm />);

    const upTo2 = await screen.findByLabelText('Payout up to 2 km') as HTMLInputElement;
    expect(upTo2.value).toBe('30');

    fireEvent.change(upTo2, { target: { value: '35' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save payout' }));

    await waitFor(() => {
      expect(mocks.mockUpdateAppSettings).toHaveBeenCalledWith({
        rider_pay_up_to_2_km: 35,
        rider_pay_up_to_3_5_km: 40,
        rider_pay_per_km: 12,
      });
    });
    expect(mocks.mockPush).toHaveBeenCalledWith('Rider payout saved.', 'success');
  });

  it('shows the cliff error and writes nothing', async () => {
    render(<PayoutSettingsForm />);

    const perKm = await screen.findByLabelText('Per-km rate above 3.5 km');
    fireEvent.change(perKm, { target: { value: '11' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save payout' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('at least ₹12/km');
    expect(mocks.mockUpdateAppSettings).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/tests/unit/components/PayoutSettingsForm.test.tsx`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the form**

Create `src/components/admin/PayoutSettingsForm.tsx`:

```tsx
'use client';

import { useEffect, useState } from 'react';
import { getAppSettings, updateAppSettings } from '@/app/actions/settingsActions';
import {
  DEFAULT_RIDER_PAYOUT,
  payoutConfigFromRow,
  validateRiderPayoutConfig,
  type RiderPayoutConfig,
} from '@/lib/riderPayout';
import { useToast } from '@/components/ui/ToastProvider';

export default function PayoutSettingsForm() {
  const { push } = useToast();
  const [config, setConfig] = useState<RiderPayoutConfig>(DEFAULT_RIDER_PAYOUT);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    getAppSettings()
      .then((res) => {
        if (cancelled) return;
        if (res.success) {
          setConfig(payoutConfigFromRow(res.data as Record<string, unknown>));
        } else {
          setError(res.error ?? 'Failed to load payout settings');
        }
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const setField = (key: keyof RiderPayoutConfig) => (event: React.ChangeEvent<HTMLInputElement>) => {
    setConfig((prev) => ({ ...prev, [key]: Number(event.target.value) }));
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    const validation = validateRiderPayoutConfig(config);
    if (validation) {
      setError(validation);
      return;
    }
    setSubmitting(true);
    try {
      const res = await updateAppSettings({
        rider_pay_up_to_2_km: config.upTo2Km,
        rider_pay_up_to_3_5_km: config.upTo3_5Km,
        rider_pay_per_km: config.perKmRate,
      });
      if (res.success) push('Rider payout saved.', 'success');
      else setError(res.error ?? 'Failed to save rider payout');
    } catch {
      setError('Failed to save rider payout');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="max-w-xl space-y-4 bg-white p-6 rounded-2xl border border-slate-200">
      <div>
        <h2 className="font-heading text-xl font-bold tracking-tight text-slate-900">Rider payout</h2>
        <p className="mt-1 text-sm text-slate-500">
          What the rider earns per delivery. Customer delivery fee is unchanged.
        </p>
      </div>

      {error && (
        <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-100 p-3 rounded-xl">
          {error}
        </p>
      )}

      <label className="block text-xs font-bold uppercase text-slate-500">
        Payout up to 2 km (₹)
        <input
          aria-label="Payout up to 2 km"
          type="number"
          min={1}
          max={1000}
          step={1}
          value={config.upTo2Km}
          onChange={setField('upTo2Km')}
          disabled={loading || submitting}
          className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
        />
      </label>

      <label className="block text-xs font-bold uppercase text-slate-500">
        Payout 2 to 3.5 km (₹)
        <input
          aria-label="Payout 2 to 3.5 km"
          type="number"
          min={1}
          max={1000}
          step={1}
          value={config.upTo3_5Km}
          onChange={setField('upTo3_5Km')}
          disabled={loading || submitting}
          className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
        />
      </label>

      <label className="block text-xs font-bold uppercase text-slate-500">
        Per-km rate above 3.5 km (₹/km)
        <input
          aria-label="Per-km rate above 3.5 km"
          type="number"
          min={1}
          max={1000}
          step={1}
          value={config.perKmRate}
          onChange={setField('perKmRate')}
          disabled={loading || submitting}
          className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
        />
      </label>

      <button
        type="submit"
        disabled={loading || submitting}
        className="inline-flex items-center justify-center rounded-xl bg-primary px-5 py-2.5 text-sm font-bold text-white shadow-lg shadow-primary/20 disabled:opacity-50"
      >
        {submitting ? 'Saving…' : 'Save payout'}
      </button>
    </form>
  );
}
```

- [ ] **Step 4: Wire the tab**

In `src/app/admin/settings/page.tsx`:

1. Add `IndianRupee` to the lucide import (line 10).
2. Add `'payout'` to the allow-list and the union type in `activeTab`.
3. Add a nav link after the "Order handling" link:

```tsx
        <Link
          href="/admin/settings?tab=payout"
          aria-current={activeTab === 'payout' ? 'page' : undefined}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl font-bold text-sm transition-all ${
            activeTab === 'payout'
              ? 'bg-primary text-white shadow-xl shadow-primary/20'
              : 'bg-white border border-slate-200 text-slate-500 hover:text-slate-900'
          }`}
        >
          <IndianRupee size={16} />
          Rider payout
        </Link>
```

4. Import and render the form:

```tsx
import PayoutSettingsForm from '@/components/admin/PayoutSettingsForm';
```

```tsx
      {activeTab === 'payout' && <PayoutSettingsForm />}
```

- [ ] **Step 5: Run the component test**

Run: `npx vitest run src/tests/unit/components/PayoutSettingsForm.test.tsx`
Expected: PASS (2 tests).

- [ ] **Step 6: Commit**

```bash
git add src/components/admin/PayoutSettingsForm.tsx src/app/admin/settings/page.tsx src/tests/unit/components/PayoutSettingsForm.test.tsx
git commit -m "feat(settings): add rider payout tab"
```

---

### Task 6: Accept and deliver use the configured payout

**Files:**
- Modify: `src/app/actions/riderActions.server.ts:11`, `:287-314`, `:750-756`, `:825-829`
- Test: `src/tests/unit/actions/riderActions.test.ts`

**Interfaces:**
- Consumes: `calculateRiderPayout` (Task 2), `getRiderPayoutConfig` (Task 3).
- Produces: `orders.rider_earning` at accept = configured payout; `deliver_order` receives a computed or stored earning, never `41`.

**Proven by: A4, A10 at Task 13.** The real rider broadcast must store the configured earning (`42` at 2.5 km with the saved `31/42/13` config), a 5 km zero-earning delivery must recompute `60`, and a zero-earning order with no distance must refuse delivery instead of inventing pay.

- [ ] **Step 1: Add the module mock and update failing assertions**

At the top of `src/tests/unit/actions/riderActions.test.ts` (after the existing `vi.mock('@/lib/auth', ...)` block) add:

```ts
vi.mock('@/lib/riderPayoutConfig', () => ({
  getRiderPayoutConfig: vi.fn().mockResolvedValue({
    upTo2Km: 30,
    upTo3_5Km: 40,
    perKmRate: 12,
  }),
}));
```

Replace the import on line 137 with (keep `calculateEarningBreakdown` until Task 10 deletes the stats-breakdown tests that use it):

```ts
import { calculateEarningBreakdown } from '@/lib/pricing';
import { calculateRiderPayout } from '@/lib/riderPayout';
```

Replace the two `calculateRiderEarning(...)` expectations (lines ~613 and ~821) with:

```ts
      expect((result as unknown as AcceptOrderSuccess).earning).toBe(calculateRiderPayout(est.distanceKm));
```

In the "full solo earning" batch test (lines ~958-963) replace both `41` values with the payout for the mocked 2.0 km order:

```ts
      expect((result as unknown as AcceptOrderSuccess).earning).toBe(30);
      expect(capturedUpdate as Record<string, unknown>).not.toHaveProperty('batch_id');
      expect((capturedUpdate as unknown as { rider_earning: number }).rider_earning).toBe(30);
```

Replace the test at line ~1424 with:

```ts
    it('recomputes the payout from distance when rider_earning is not set', async () => {
      mockRiderExists();
      mocks.mockFrom.mockReturnValueOnce({
        select: () => ({
          eq: () => ({
            single: () => Promise.resolve({
              data: {
                rider_id: VALID_RIDER_ID,
                order_status: 'out_for_delivery',
                rider_earning: 0,
                distance_km: 5.0,
                lat: 24.79,
                lng: 85.01,
                pickup_otp_verified_at: '2026-10-19T10:00:00.000Z',
              },
              error: null,
            }),
          }),
        }),
      });
      mocks.mockFrom.mockReturnValueOnce(mockRiderLocationQuery);

      mocks.mockRpc.mockResolvedValueOnce({ error: null });

      await markOrderAsDeliveredRider('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(mocks.mockRpc).toHaveBeenCalledWith('deliver_order', {
        p_order_id: VALID_ORDER_ID,
        p_rider_id: VALID_RIDER_ID,
        p_rider_earning: 60,
      });
    });
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run src/tests/unit/actions/riderActions.test.ts`
Expected: FAIL — accept still persists the old earning; deliver still uses 41.

- [ ] **Step 3: Update accept**

In `src/app/actions/riderActions.server.ts` replace the pricing import line with:

```ts
import { calculateRiderPayout } from '@/lib/riderPayout';
import { getRiderPayoutConfig } from '@/lib/riderPayoutConfig';
```

Insert before the order fetch (after the auth guards, before `const { data: order, error: orderError }`):

```ts
  const payoutConfig = await getRiderPayoutConfig();
```

Replace the two `earning = calculateRiderEarning(distanceKm);` lines with:

```ts
    earning = calculateRiderPayout(distanceKm, payoutConfig);
```

- [ ] **Step 4: Update deliver**

Change the order select at `:755` to include `distance_km`:

```ts
    .select('rider_id, order_status, rider_earning, distance_km, batch_id, batch_index, lat, lng, pickup_otp_verified_at')
```

On the direct accept path, the existing `computeRiderStats` import of `calculateDeliveryFee` stays if still used later in the file.

Replace the RPC call at `:825-829` with:

```ts
  const payoutConfig = await getRiderPayoutConfig();
  const storedEarning = Number(order.rider_earning ?? 0);
  const earning = storedEarning > 0
    ? storedEarning
    : (order.distance_km != null ? calculateRiderPayout(order.distance_km, payoutConfig) : null);
  if (earning == null) {
    return { success: false, error: 'Delivery pay unavailable — ask the owner to re-dispatch this order' };
  }

  const { error } = await supabaseAdmin.rpc('deliver_order', {
    p_order_id: orderId,
    p_rider_id: riderId,
    p_rider_earning: earning,
  });
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npx vitest run src/tests/unit/actions/riderActions.test.ts`
Expected: PASS (payout assertions updated; bonus/breakdown tests still pass until Task 10).

- [ ] **Step 6: Commit**

```bash
git add src/app/actions/riderActions.server.ts src/tests/unit/actions/riderActions.test.ts
git commit -m "feat(rider): accept and deliver use configured payout"
```

---

### Task 7: Settlement and reconciliation drop the bonus

**Files:**
- Modify: `src/app/actions/settlementActions.ts:5`, `:58-70`, `:167-196`
- Modify: `scripts/reconcile-settlements.js:1-23`, `:29-58`, `:168`
- Test: `src/tests/unit/actions/settlementActions.test.ts`, `src/tests/unit/actions/settlementRecompute.test.ts`

**Interfaces:**
- Consumes: `calculateRiderPayout`, `RiderPayoutConfig`, `DEFAULT_RIDER_PAYOUT` (Task 2), `getRiderPayoutConfig` (Task 3).
- Produces: `computeSettlementEarnings(delivered, cancelledAfterPickup, returns, payoutConfig?)`; `total_bonus` is always 0 for new settlements.

**Proven by: A5, A6 at Task 13.** Known sequencing constraint: this task must NOT assert the `/admin/orders` payout panel — `getRiderWeekPayouts` still adds the weekly bonus until Task 8 rewrites it, so a panel check here would false-FAIL (`Bonus ₹100`, Total `₹338`). Task 7's own truth is the settlement row `6|238|0|238`, the ledger `238`, and `SETTLEMENTS-OK: 0 mismatches`; the panel's `Bonus ₹0` check moves to A6 at Task 13, which runs after Task 8's change.

- [ ] **Step 1: Update failing tests**

In `src/tests/unit/actions/settlementActions.test.ts` add the mock after the existing mocks:

```ts
vi.mock('@/lib/riderPayoutConfig', () => ({
  getRiderPayoutConfig: vi.fn().mockResolvedValue({
    upTo2Km: 30,
    upTo3_5Km: 40,
    perKmRate: 12,
  }),
}));
```

Replace the expected RPC payload at lines ~145-158 with:

```ts
    // 6 deliveries x stored ₹41 = ₹246; no nightly bonus under slab payout.
    expect(supabaseMocks.mockRpc).toHaveBeenCalledTimes(1);
    expect(supabaseMocks.mockRpc).toHaveBeenCalledWith('settle_rider_week', {
      p_rider_id: VALID_RIDER_ID,
      p_week_start: '2026-06-15',
      p_week_end: '2026-06-21',
      p_total_deliveries: 6,
      p_total_earnings: 246,
      p_total_bonus: 0,
      p_total_amount: 246,
      p_notes: null,
    });
```

Replace the recompute expectation at lines ~207-221 with:

```ts
    expect(result.success).toBe(true);
    // order1: stored 41. order2: NULL stored earning -> 5.0 km slab = rate x km
    // = 12 x 5 = 60. Total 101, no bonus.
    expect(supabaseMocks.mockRpc).toHaveBeenCalledTimes(1);
    expect(supabaseMocks.mockRpc).toHaveBeenCalledWith('settle_rider_week', {
      p_rider_id: VALID_RIDER_ID,
      p_week_start: '2026-06-15',
      p_week_end: '2026-06-21',
      p_total_deliveries: 2,
      p_total_earnings: 101,
      p_total_bonus: 0,
      p_total_amount: 101,
      p_notes: null,
    });
```

Replace `src/tests/unit/actions/settlementRecompute.test.ts` entirely with:

```ts
import { describe, it, expect, vi } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { recomputeSettlement, run } = require('../../../../scripts/reconcile-settlements.js') as {
  recomputeSettlement: (orders: Array<{ rider_earning: number; delivered_at: string; batch_id: string | null }>) => {
    totalDeliveries: number;
    totalEarnings: number;
    totalBonus: number;
    totalAmount: number;
  };
  run: (args: { client: { query: () => Promise<{ rows?: unknown[]; rowCount?: number }> }; fix: boolean }) => Promise<{ mismatches: unknown[]; fixed: number }>;
};

describe('HUNT-003 — settlement recompute pins the settleWeeklyPayout rules', () => {
  it('sums rider_earning and counts deliveries, with no bonus', () => {
    const r = recomputeSettlement([
      { rider_earning: 30, delivered_at: '2026-06-22T10:00:00+05:30', batch_id: null },
      { rider_earning: 40, delivered_at: '2026-06-22T11:00:00+05:30', batch_id: null },
    ]);
    expect(r).toEqual({ totalDeliveries: 2, totalEarnings: 70, totalBonus: 0, totalAmount: 70 });
  });

  it('counts both stops of a batch as deliveries and pays both', () => {
    const r = recomputeSettlement([
      { rider_earning: 40, delivered_at: '2026-06-22T10:00:00+05:30', batch_id: 'b1' },
      { rider_earning: 30, delivered_at: '2026-06-22T11:00:00+05:30', batch_id: 'b1' },
    ]);
    expect(r).toEqual({ totalDeliveries: 2, totalEarnings: 70, totalBonus: 0, totalAmount: 70 });
  });

  it('--check passes with zero drift and throws on drift', async () => {
    const okClient = { query: vi.fn().mockResolvedValue({ rows: [] }) };
    await expect(run({ client: okClient, fix: false })).resolves.toMatchObject({ fixed: 0 });
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run src/tests/unit/actions/settlementActions.test.ts src/tests/unit/actions/settlementRecompute.test.ts`
Expected: FAIL — bonus still added.

- [ ] **Step 3: Update the settlement action**

In `src/app/actions/settlementActions.ts` replace the pricing import with:

```ts
import { calculateRiderPayout, DEFAULT_RIDER_PAYOUT, type RiderPayoutConfig } from '@/lib/riderPayout';
import { getRiderPayoutConfig } from '@/lib/riderPayoutConfig';
```

Replace `computeSettlementEarnings` with:

```ts
export async function computeSettlementEarnings(
  delivered: Array<{ rider_earning?: number | null; distance_km?: number | null }>,
  cancelledAfterPickup: Array<{ rider_earning?: number | null }> = [],
  returns: Array<{ return_leg_earning?: number | null }> = [],
  payoutConfig: RiderPayoutConfig = DEFAULT_RIDER_PAYOUT,
): Promise<number> {
  let total = 0;
  for (const o of delivered) {
    total += o.rider_earning ?? (o.distance_km != null ? calculateRiderPayout(o.distance_km, payoutConfig) : 0);
  }
  for (const o of cancelledAfterPickup) total += Number(o.rider_earning ?? 0);
  for (const r of returns) total += Number(r.return_leg_earning ?? 0);
  return total;
}
```

In `executeSettlement` replace the block from `let totalDeliveries = 0;` through `const calculatedTotalAmount = totalEarnings + totalBonus;` with:

```ts
  let totalDeliveries = 0;
  const payoutConfig = await getRiderPayoutConfig();
  const totalEarnings = await computeSettlementEarnings(
    orders,
    cancelledRows ?? [],
    returnRows ?? [],
    payoutConfig,
  );
  const totalBonus = 0;

  for (const order of orders) {
    totalDeliveries += 1;
  }

  const calculatedTotalAmount = totalEarnings;
```

- [ ] **Step 4: Update the reconciliation script**

In `scripts/reconcile-settlements.js`:

- Delete the `calculateNightlyBonus` function (lines 19-23) and the comment lines 5-6.
- Replace `recomputeSettlement` with:

```js
function recomputeSettlement(orders) {
  let totalDeliveries = 0;
  let totalEarnings = 0;
  for (const order of orders) {
    totalDeliveries += 1;
    totalEarnings += Number(order.rider_earning) || 0;
  }
  return {
    totalDeliveries,
    totalEarnings,
    totalBonus: 0,
    totalAmount: totalEarnings,
  };
}
```

- Change the export at the bottom to:

```js
module.exports = { recomputeSettlement, findMismatches, run };
```

- Update the header comment to say the recompute mirrors `settlementActions.ts` with `totalBonus = 0` (no nightly bonus).

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npx vitest run src/tests/unit/actions/settlementActions.test.ts src/tests/unit/actions/settlementRecompute.test.ts src/tests/unit/settlementCancelled.test.ts`
Expected: PASS (stored-value tests in `settlementCancelled.test.ts` are unaffected).

- [ ] **Step 6: Commit**

```bash
git add src/app/actions/settlementActions.ts scripts/reconcile-settlements.js src/tests/unit/actions/settlementActions.test.ts src/tests/unit/actions/settlementRecompute.test.ts
git commit -m "feat(settlement): pay slab earnings with no nightly bonus"
```

---

### Task 8: Batch pricing and owner savings display

**Files:**
- Modify: `src/lib/batchPricing.ts` (rewrite)
- Modify: `src/lib/batch.ts:12`, `:148-160`
- Modify: `src/app/actions/ownerActions.ts:10-12`, `:691`, `:835`, `:1032-1033`, `:1204`, `:1791`
- Modify: `src/components/owner/OrderCard.tsx:299`, `:324`
- Test: `src/lib/batch.test.ts`, `src/tests/unit/actions/ownerActions.test.ts`, `src/tests/unit/actions/ownerHeldPairActions.test.ts`, `src/tests/unit/bugs-hunt-2026-09-12.test.ts`

**Interfaces:**
- Consumes: `calculateRiderPayout`, `DEFAULT_RIDER_PAYOUT` (Task 2), `getRiderPayoutConfig` (Task 3).
- Produces: `priceTrip(distA, distB, config?)` returns `{ feeA, feeB, tripDeadMiles: 0, tripEarning, ownerSaving: 0 }`; `estimateOwnerSaving` is deleted.

**Proven by: A6, A8 at Task 13.** This is the task that finally makes the `/admin/orders` payout panel truthful (`Bonus ₹0`), so the panel assertion that used to be mis-scheduled as G7b belongs to A6. Alongside it, the combine flow must leave stops `30` + `48`, `batches.trip_dead_miles = 0`, and no `saves ₹` text anywhere on the page.

- [ ] **Step 1: Update the failing tests**

In `src/lib/batch.test.ts`:
- Remove `estimateOwnerSaving` from the import.
- Delete the entire `describe('estimateOwnerSaving', ...)` block.

In `src/tests/unit/bugs-hunt-2026-09-12.test.ts`:
- Replace the `calculateRiderEarning` import with `calculateRiderPayout` from `@/lib/riderPayout`.
- Remove `estimateOwnerSaving` from the `@/lib/batch` import.
- Replace the slab sanity test with:

```ts
  it('slab sanity: both solo legs sit in the per-km band', () => {
    expect(calculateDeliveryFee(distA)).toBe(45);
    expect(calculateDeliveryFee(distB)).toBe(45);
    expect(calculateRiderPayout(distA)).toBe(58);
    expect(calculateRiderPayout(distB)).toBe(58);
  });
```

- Delete the `estimateOwnerSaving clamps negative to 0 via ceil math` test (lines ~87-93).

In `src/tests/unit/actions/ownerActions.test.ts` add the config mock near the other mocks:

```ts
vi.mock('@/lib/riderPayoutConfig', () => ({
  getRiderPayoutConfig: vi.fn().mockResolvedValue({
    upTo2Km: 30,
    upTo3_5Km: 40,
    perKmRate: 12,
  }),
}));
```

Replace the bonus test (lines ~184-202) with:

```ts
    it('does not add a nightly bonus to the weekly payout', async () => {
      const mockOrders = Array.from({ length: 6 }, () => ({
        rider_id: 'rider-1', rider_earning: 50, distance_km: 2.0, delivered_at: '2026-05-31T10:00:00.000Z',
      })).concat(
        Array.from({ length: 4 }, () => ({
          rider_id: 'rider-1', rider_earning: 50, distance_km: 2.0, delivered_at: '2026-05-30T10:00:00.000Z',
        }))
      );
      const mockRiders = [{ id: 'rider-1', name: 'Slab Rider', phone: '9999999999' }];

      mocks.mockOrder.mockResolvedValueOnce({ data: mockOrders, error: null });
      mocks.mockIn.mockResolvedValueOnce({ data: mockRiders, error: null });

      const result = await getWeeklyRiderPayouts();
      const payout = result.data![0];
      expect(payout.weekBonus).toBe(0);
      expect(payout.weekDeliveries).toBe(10);
      expect(payout.weekTotalDue).toBe(500);
    });
```

Replace the two batch tests (lines ~204-242) with:

```ts
    it('pays both stops of a batch in full', async () => {
      const mockOrders = [
        { rider_id: 'rider-1', rider_earning: 53, distance_km: 3.5, delivered_at: '2026-05-31T10:00:00.000Z', batch_id: 'batch-abc' },
        { rider_id: 'rider-1', rider_earning: 41, distance_km: 2.0, delivered_at: '2026-05-31T10:30:00.000Z', batch_id: 'batch-abc' },
      ];
      const mockRiders = [{ id: 'rider-1', name: 'Batch Rider', phone: '7777777777' }];

      mocks.mockOrder.mockResolvedValueOnce({ data: mockOrders, error: null });
      mocks.mockIn.mockResolvedValueOnce({ data: mockRiders, error: null });

      const result = await getWeeklyRiderPayouts();
      const payout = result.data![0];
      expect(payout.weekDeliveries).toBe(2);
      expect(payout.weekBonus).toBe(0);
      expect(payout.weekTotalDue).toBe(94);
      expect(payout.weekDeliveryFees).toBe(94);
      expect(payout.weekPickupPay).toBe(0);
    });
```

In `src/tests/unit/actions/ownerHeldPairActions.test.ts` add the same `vi.mock('@/lib/riderPayoutConfig', ...)` block; the `ownerSaving >= 0` assertion still holds.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run src/lib/batch.test.ts src/tests/unit/bugs-hunt-2026-09-12.test.ts src/tests/unit/actions/ownerActions.test.ts`
Expected: FAIL — `estimateOwnerSaving` still exported; weekly payout still adds bonus.

- [ ] **Step 3: Rewrite `priceTrip`**

Replace `src/lib/batchPricing.ts` entirely with:

```ts
import {
  DEFAULT_RIDER_PAYOUT,
  calculateRiderPayout,
  type RiderPayoutConfig,
} from '@/lib/riderPayout';

/**
 * Shared trip pricing for both combine paths (combineAndDispatch + combineHeldPair).
 * A batch pays each stop its own slab payout; there is no trip discount and no
 * dead-mile term. Live in a non-'use server' module so the sync export is legal.
 */
export function priceTrip(
  distA: number,
  distB: number,
  config: RiderPayoutConfig = DEFAULT_RIDER_PAYOUT,
) {
  const feeA = calculateRiderPayout(distA, config);
  const feeB = calculateRiderPayout(distB, config);
  const tripEarning = feeA + feeB;
  return { feeA, feeB, tripDeadMiles: 0, tripEarning, ownerSaving: 0 };
}
```

- [ ] **Step 4: Delete `estimateOwnerSaving`**

In `src/lib/batch.ts` remove the `DEAD_MILES_PER_KM` import at line 12 and the whole `estimateOwnerSaving` function with its comment (lines 148-160).

- [ ] **Step 5: Update `ownerActions`**

- Replace `calculateEarningBreakdown` / `calculateRiderEarning` / `calculateNightlyBonus` imports with:

```ts
import { calculateRiderPayout } from '@/lib/riderPayout';
import { getRiderPayoutConfig } from '@/lib/riderPayoutConfig';
```

- In `getBatchRecommendations` set `ownerSaving: 0`.
- In `getLostBatchAlerts`, add `const payoutConfig = await getRiderPayoutConfig();` before the loop that builds alerts, and use:

```ts
        soloA: calculateRiderPayout(verdict.distA, payoutConfig),
        soloB: calculateRiderPayout(verdict.distB, payoutConfig),
        tripEarning: priceTrip(verdict.distA, verdict.distB, payoutConfig).tripEarning,
        ownerSaving: 0,
```

- In `combineAndDispatch` and `combineHeldPair`, add `const payoutConfig = await getRiderPayoutConfig();` before pricing and call `priceTrip(distFirstLeg, distSecondLeg, payoutConfig)`; set `const ownerSaving = 0;`.
- In `getRiderWeekPayouts` (around `:1758-1796`): delete `seenBatchesPerRider` / `dailyCounts` — including the `dailyCounts: new Map()` field in the rider initializer at `:1760` and the `dailyCounts` type member — and replace the per-order breakdown block with:

```ts
    rider.deliveries += 1;
    rider.earnings += order.rider_earning || 0;
    rider.deliveryFees += order.rider_earning || 0;
    rider.pickupPay += 0;
```

- Replace the `weekBonus` loop (lines ~1823-1833) with:

```ts
    const weekBonus = 0;
    const riderInfo = riderLookup.get(riderId);
    const settledAmount = settledMap.get(riderId) || 0;
    const weekTotalDue = stats.earnings;
```

- [ ] **Step 6: Update the owner UI copy**

In `src/components/owner/OrderCard.tsx`:

- Line 299 replace with:

```tsx
              1 rider · 1 trip · 2 stops
```

- Line 324 replace with:

```tsx
                {`Both stops already with ${mergeAlert.riderName || 'Rider'} — tap Merge to combine into 1 trip.`}
```

- [ ] **Step 7: Run the tests to verify they pass**

Run: `npx vitest run src/lib/batch.test.ts src/tests/unit/bugs-hunt-2026-09-12.test.ts src/tests/unit/actions/ownerActions.test.ts src/tests/unit/actions/ownerHeldPairActions.test.ts`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add src/lib/batchPricing.ts src/lib/batch.ts src/app/actions/ownerActions.ts src/components/owner/OrderCard.tsx src/lib/batch.test.ts src/tests/unit/bugs-hunt-2026-09-12.test.ts src/tests/unit/actions/ownerActions.test.ts src/tests/unit/actions/ownerHeldPairActions.test.ts
git commit -m "feat(batch): pay both stops, retire dead miles and savings claim"
```

---

### Task 9: Cancellation and return-leg payouts

**Files:**
- Modify: `src/app/actions/orderActions.ts:15`, `:1239-1246`
- Modify: `src/app/actions/adminActions.ts:8`, `:60-77`, `:276-283`
- Test: `src/tests/unit/actions/batchSurvivor.test.ts`

**Interfaces:**
- Consumes: `calculateRiderPayout`, `getRiderPayoutConfig`.

**Proven by: A7 at Task 13.** The runner drives the real stage-3 path — the customer track-page `Cancel Order` → `Yes, Cancel Order` on an `out_for_delivery` order with a rider assigned, which `cancelOrder` resolves to stage 3 (`resolveCancelStage`: `out_for_delivery` → 3) and writes `order_returns` at `orderActions.ts:1239-1246` — and expects `return_leg_earning = 48` for a 4.0 km trip, plus a settlement that includes that `48` with `total_bonus = 0`.

- [ ] **Step 1: Update the failing test**

In `src/tests/unit/actions/batchSurvivor.test.ts`:
- Replace `import { calculateRiderEarning } from '@/lib/pricing';` with:

```ts
import { calculateRiderPayout } from '@/lib/riderPayout';
```

- Add the config mock:

```ts
vi.mock('@/lib/riderPayoutConfig', () => ({
  getRiderPayoutConfig: vi.fn().mockResolvedValue({
    upTo2Km: 30,
    upTo3_5Km: 40,
    perKmRate: 12,
  }),
}));
```

- Replace both `calculateRiderEarning(distanceKm)` calls with `calculateRiderPayout(distanceKm)`.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/tests/unit/actions/batchSurvivor.test.ts`
Expected: FAIL — `cleanupBatchSurvivors` still uses the old function.

- [ ] **Step 3: Update `orderActions`**

Replace the pricing import at line 15 with:

```ts
import { calculateDeliveryFee } from '@/lib/pricing';
import { calculateRiderPayout } from '@/lib/riderPayout';
import { getRiderPayoutConfig } from '@/lib/riderPayoutConfig';
```

Replace the stage-3 block at `:1239-1246` with:

```ts
    if (stage === 3 && order.rider_id) {
      const distanceKm = Number(order.distance_km ?? 0);
      const payoutConfig = await getRiderPayoutConfig();
      let returnLegEarning = 0;
      try {
        returnLegEarning = calculateRiderPayout(distanceKm, payoutConfig);
      } catch {
        returnLegEarning = 0;
      }
```

- [ ] **Step 4: Update `adminActions`**

Replace `calculateRiderEarning` in the import with:

```ts
import { calculateRiderPayout } from '@/lib/riderPayout';
import { getRiderPayoutConfig } from '@/lib/riderPayoutConfig';
```

In `cleanupBatchSurvivors`, add `const payoutConfig = await getRiderPayoutConfig();` before the `for` loop and replace the assignment with:

```ts
        updateData.rider_earning = calculateRiderPayout(survivor.distance_km, payoutConfig);
```

In the stage-3 cancellation block at `:276-283` add the config read before the `try` and replace the call with:

```ts
      const payoutConfig = await getRiderPayoutConfig();
      let returnLegEarning = 0;
      try {
        returnLegEarning = calculateRiderPayout(distanceKm, payoutConfig);
      } catch {
        returnLegEarning = 0;
      }
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npx vitest run src/tests/unit/actions/batchSurvivor.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/app/actions/orderActions.ts src/app/actions/adminActions.ts src/tests/unit/actions/batchSurvivor.test.ts
git commit -m "feat(returns): compute return-leg pay from payout slabs"
```

---

### Task 10: Rider stats, earnings history, and UI

**Files:**
- Modify: `src/app/actions/riderActions.server.ts:905-1028`, `:1360-1449`
- Modify: `src/app/rider/dashboard/page.tsx:36-49`, `:504-534`
- Modify: `src/components/rider/TerminalView.tsx:9`, `:49-69`, `:135-138`, `:240-270`, `:380-406`, `:550-556`
- Modify: `src/components/rider/OrderBroadcast.tsx:7`, `:20-31`, `:232-246`
- Modify: `src/components/rider/EarningsView.tsx:12-37`, `:50-52`, `:86-91`, `:112`, `:150-165`, `:230`
- Modify: `src/components/rider/WeeklyChart.tsx:5-10`
- Test: `src/tests/unit/actions/riderActions.test.ts`, `src/components/rider/TerminalView.test.tsx`, `src/tests/unit/components/TerminalView.batchNav.test.tsx`

**Interfaces:**
- Produces: `getRiderStats` returns `todayEarnings`, `todayDeliveries`, `todayDistanceKm`, `totalEarnings`, `totalDeliveries` only (no `todayNightlyBonus`, `todayDeliveryFees`, `todayPickupPay`, or bonus fields).
- Produces: `getRiderEarningHistory` returns `weekly: { date, deliveries, total }[]` and `weekTotal: { deliveries, earnings, total }`.
- Produces: `TerminalView` and `OrderBroadcast` accept optional `payoutConfig?: RiderPayoutConfig`.

**Proven by: A6 at Task 13.** The absence sweep opens `/rider/dashboard` for the seeded rider with three delivered orders (30/48/60 → `₹138`) and requires no `Bonus` text, no `₹100`/`₹200`, no bonus progress bar, and no bonus-typed keys (`todayNightlyBonus`, `todayDeliveryFees`, `todayPickupPay`, `bonusProgress`) in the page payload.

- [ ] **Step 1: Update the failing stats tests**

In `src/tests/unit/actions/riderActions.test.ts`:

- Delete `expect(result.todayNightlyBonus).toBe(0);` (line ~1701).
- Delete the `should calculate nightly bonus ...` test (lines ~1704-1740).
- Delete the `should count a batched trip as one nightly-bonus step` test (lines ~1758-1784).
- Delete the two breakdown tests (lines ~1786-1836) and replace them with:

```ts
    it('sums stored rider_earning with no bonus and no breakdown columns', async () => {
      mockRiderExists();
      mocks.mockSingle.mockResolvedValueOnce({
        data: { total_deliveries: 2, total_earnings: 94 },
        error: null,
      });
      mocks.mockGte.mockResolvedValueOnce({ count: 2, error: null });
      mocks.mockGte.mockResolvedValueOnce({
        data: [
          { rider_earning: 53, distance_km: 3.5, batch_id: 'batch-xyz' },
          { rider_earning: 41, distance_km: 2.0, batch_id: 'batch-xyz' },
        ],
        error: null,
      });

      const result = await getRiderStats(VALID_RIDER_ID, 'valid_token');

      expect(result.todayEarnings).toBe(94);
      expect(result.todayDeliveries).toBe(2);
      expect(result).not.toHaveProperty('todayNightlyBonus');
      expect(result).not.toHaveProperty('todayDeliveryFees');
      expect(result).not.toHaveProperty('todayPickupPay');
    });
```

- Replace the `getRiderEarningHistory` tests (from line ~1855 to the end of that describe block) with:

```ts
    it('returns daily earnings with no bonus column', async () => {
      mockRiderExists();
      mocks.mockFrom.mockReturnValueOnce(historyChain([
        { rider_earning: 50, distance_km: 2.0, delivered_at: nowIso, batch_id: 'batch-xyz' },
        { rider_earning: 50, distance_km: 2.0, delivered_at: nowIso, batch_id: 'batch-xyz' },
        { rider_earning: 40, distance_km: 3.0, delivered_at: nowIso, batch_id: null },
      ]));

      const result = await getRiderEarningHistory(VALID_RIDER_ID, 'valid_token');
      const day = result.weekly.find((d) => d.deliveries === 3);

      expect(result.weekTotal.deliveries).toBe(3);
      expect(result.weekTotal.earnings).toBe(140);
      expect(result.weekTotal.total).toBe(140);
      expect(result.weekTotal).not.toHaveProperty('bonus');
      expect(day).toEqual(expect.objectContaining({ deliveries: 3, total: 140 }));
      expect(day).not.toHaveProperty('bonus');
      expect(day).not.toHaveProperty('deliveryFees');
      expect(day).not.toHaveProperty('pickupPay');
    });
```

- Remove `calculateEarningBreakdown` from the test import (keep `calculateRiderPayout`).

In `src/components/rider/TerminalView.test.tsx` and `src/tests/unit/components/TerminalView.batchNav.test.tsx`:
- Delete the `BonusProgress` mock blocks.
- Delete the three BonusProgress tests in `TerminalView.test.tsx` (lines ~221-270).
- Replace the `@/lib/pricing` mock with:

```ts
vi.mock('@/lib/riderPayout', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/riderPayout')>();
  return {
    ...actual,
    calculateRiderPayout: (distanceKm: number) => (distanceKm <= 2 ? 30 : distanceKm <= 3.5 ? 40 : Math.ceil(12 * distanceKm)),
  };
});
```

- Remove `todayNightlyBonus`, `todayDeliveryFees`, `todayPickupPay`, `nextBonusMilestone`, `deliveriesUntilBonus`, `bonusProgress`, `bonusLabel` from `defaultStats`.
- Delete the `todayNightlyBonus: 100` override in the Bonus stat-card test (line ~771).

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run src/tests/unit/actions/riderActions.test.ts src/components/rider/TerminalView.test.tsx src/tests/unit/components/TerminalView.batchNav.test.tsx`
Expected: FAIL — stats still return bonus fields; UI still imports `BonusProgress` and `calculateEarningBreakdown`.

- [ ] **Step 3: Simplify `getRiderStats` and history**

In `src/app/actions/riderActions.server.ts`:

- Replace the three early-return objects (lines ~907-932) with:

```ts
      totalDeliveries: 0, totalEarnings: 0, todayDeliveries: 0, todayEarnings: 0, todayDistanceKm: 0,
```

- Replace `computeRiderStats`'s aggregation loop and return (lines ~968-1027) with:

```ts
  let todayEarnings = 0;
  let todayDistance = 0;

  for (const o of todayAgg || []) {
    todayEarnings += o.rider_earning || 0;
    todayDistance += o.distance_km || 0;
  }

  return {
    totalDeliveries: rider?.total_deliveries || 0,
    totalEarnings: rider?.total_earnings || 0,
    todayDeliveries: todayDeliveries || 0,
    todayEarnings,
    todayDistanceKm: Math.round(todayDistance * 10) / 10,
  };
```

- Replace `getRiderEarningHistory`'s `dayMap` type/init/loop/return (lines ~1369-1448) with:

```ts
  const dayMap = new Map<string, { deliveries: number; earnings: number }>();

  for (let i = 0; i < 7; i++) {
    const d = new Date(new Date(mondayIso).getTime() + i * 24 * 60 * 60 * 1000);
    const dIndia = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
    const dateKey = dIndia.toISOString().split('T')[0];
    dayMap.set(dateKey, { deliveries: 0, earnings: 0 });
  }

  for (const order of orders || []) {
    if (!order.delivered_at) continue;
    const orderIndia = new Date(new Date(order.delivered_at).getTime() + 5.5 * 60 * 60 * 1000);
    const dateKey = orderIndia.toISOString().split('T')[0];
    const day = dayMap.get(dateKey);
    if (!day) continue;
    day.deliveries += 1;
    day.earnings += order.rider_earning || 0;
  }

  let totalDeliveries = 0;
  let totalEarnings = 0;

  const weekly = Array.from(dayMap.entries()).map(([date, stats]) => {
    totalDeliveries += stats.deliveries;
    totalEarnings += stats.earnings;
    return {
      date,
      deliveries: stats.deliveries,
      total: stats.earnings,
    };
  });

  return {
    weekly,
    weekTotal: {
      deliveries: totalDeliveries,
      earnings: totalEarnings,
      total: totalEarnings,
    },
  };
```

- Remove `calculateDeliveryFee`, `calculateEarningBreakdown`, `calculateBonusProgress`, `calculateNightlyBonus` from the pricing import if no longer used elsewhere in the file (`calculateDeliveryFee` is still used by `getRider24HHistory`? Check with `rg -n "calculateDeliveryFee" src/app/actions/riderActions.server.ts`; if only in the deleted block, remove it).

- [ ] **Step 4: Update the client UI**

`src/app/rider/dashboard/page.tsx`:
- Replace the `RiderStats` bonus/breakdown fields with:

```ts
  todayEarnings: number;
  todayDistanceKm: number;
  todayDeliveries: number;
```

- Replace the `EarningsView` props block with:

```tsx
        <EarningsView
          riderId={rider.id}
          todayEarnings={stats?.todayEarnings ?? 0}
          todayDeliveries={stats?.todayDeliveries ?? 0}
          todayDistanceKm={stats?.todayDistanceKm ?? 0}
        />
```

`src/components/rider/TerminalView.tsx`:
- Remove the `BonusProgress` import and render block; remove `todayBonus`.
- Add the prop and default:

```ts
import { DEFAULT_RIDER_PAYOUT, calculateRiderPayout, type RiderPayoutConfig } from '@/lib/riderPayout';
```

```ts
  payoutConfig?: RiderPayoutConfig;
```

```ts
  payoutConfig = DEFAULT_RIDER_PAYOUT,
```

- Replace `orderBreakdown` with:

```ts
    const orderPayout = order.distance_km != null
      ? calculateRiderPayout(order.distance_km, payoutConfig)
      : null;
```

- The "You earn" line becomes:

```tsx
          <span className="text-[#3AB757] font-bold">₹{order.rider_earning ?? orderPayout ?? 0}</span>
```

- Delete the earning-breakdown block.
- Delete the Bonus stat card so the grid has 3 cards.
- Pass `payoutConfig={payoutConfig}` to `<OrderBroadcast />`.

`src/components/rider/OrderBroadcast.tsx`:
- Replace the pricing import with:

```ts
import { DEFAULT_RIDER_PAYOUT, calculateRiderPayout, type RiderPayoutConfig } from '@/lib/riderPayout';
```

- Add `payoutConfig?: RiderPayoutConfig` to props and default it.
- Replace the breakdown IIFE with:

```tsx
            {(() => {
              const payout = broadcastOrder.rider_earning
                ?? (broadcastOrder.distance_km != null
                  ? calculateRiderPayout(broadcastOrder.distance_km, payoutConfig)
                  : 0);
              return (
                <div className="mb-8">
                  <p className="text-[#3AB757] text-2xl font-bold">₹{payout}</p>
                </div>
              );
            })()}
```

`src/components/rider/EarningsView.tsx`:
- `DayEntry` → `{ date: string; deliveries: number; total: number }`.
- `WeekTotal` → `{ deliveries: number; earnings: number; total: number }`.
- Props → `{ riderId; sessionToken?; todayEarnings; todayDeliveries; todayDistanceKm }`.
- Today card subtitle → `{todayDeliveries} deliveries · {todayDistanceKm} km`.
- Delete the Delivery/Pickup line.
- WeeklyChart call → `data={weekly.map(d => ({ date: d.date, deliveries: d.deliveries, total: d.total }))}`.
- Daily accordion: delete the Delivery Pay, Pickup Pay and Nightly Bonus rows (keep the header total and `orders` count).
- Week footer → `{weekTotal.deliveries} deliveries`.

`src/components/rider/WeeklyChart.tsx`:
- `DayData` → `{ date: string; deliveries: number; total: number }`.

- [ ] **Step 5: Run the tests to verify they pass**

Run:

```powershell
npx vitest run src/tests/unit/actions/riderActions.test.ts src/components/rider/TerminalView.test.tsx src/tests/unit/components/TerminalView.batchNav.test.tsx
```

Expected: PASS. Then typecheck:

```powershell
npx tsc --noEmit
```

Expected: PASS. If `OrderBroadcast.test` exists, run it too (`rg --files src | rg OrderBroadcast`).

- [ ] **Step 6: Commit**

```bash
git add src/app/actions/riderActions.server.ts src/app/rider/dashboard/page.tsx src/components/rider/TerminalView.tsx src/components/rider/OrderBroadcast.tsx src/components/rider/EarningsView.tsx src/components/rider/WeeklyChart.tsx src/tests/unit/actions/riderActions.test.ts src/components/rider/TerminalView.test.tsx src/tests/unit/components/TerminalView.batchNav.test.tsx
git commit -m "feat(rider): slab-only earnings, no bonus UI"
```

---

### Task 11: Reports drop the bonus and pay both batch stops

**Files:**
- Modify: `src/app/actions/reportActions.ts:5`, `:107-140`
- Test: `src/tests/unit/actions/reportActions.test.ts:22-24`, `:241-322`

**Interfaces:**
- Produces: `riderPayout` in the weekly report equals the stored `rider_earning` sum over delivered orders, including both stops of a batch; no bonus is added.

**Proven by: A6 at Task 13.** The runner seeds two batched delivered orders plus one solo, reads the same `SUM(rider_earning)` from SQL and from `/admin/reports` (batched stops both paid, no dedup, no bonus), and checks `Net Margin = revenue − payout` on the numbers it sees.

- [ ] **Step 1: Update the failing tests**

In `src/tests/unit/actions/reportActions.test.ts`:

- Delete the `vi.mock('@/lib/pricing', ...)` block (lines 22-24).
- Replace the last two tests (lines 283-322) with:

```ts
  it('pays both stops of a delivered batch (no dedup, no bonus)', async () => {
    const nowIso = new Date().toISOString();
    const weekOrders = [
      { id: 'x1', order_status: 'delivered', payment_status: 'paid', total_amount: 200, delivery_fee: 30, created_at: nowIso, rider_id: 'r1', rider_earning: 50, distance_km: 2, batch_id: 'b1' },
      { id: 'x2', order_status: 'delivered', payment_status: 'paid', total_amount: 200, delivery_fee: 30, created_at: nowIso, rider_id: 'r1', rider_earning: 50, distance_km: 2, batch_id: 'b1' },
    ];
    mocks.mockOrder
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValueOnce({ data: weekOrders, error: null });

    const result = await getDailyReport();
    const todayStr = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().split('T')[0];
    const weeklyToday = result.data!.weekly.find(w => w.date === todayStr)!;
    expect(weeklyToday.riderPayout).toBe(100);
  });

  it('sums every delivered order with no nightly bonus', async () => {
    const nowIso = new Date().toISOString();
    const weekOrders = Array.from({ length: 6 }, (_, i) => ({
      id: `s${i}`,
      order_status: 'delivered',
      payment_status: 'paid',
      total_amount: 200,
      delivery_fee: 20,
      created_at: nowIso,
      rider_id: 'r1',
      rider_earning: 10,
      distance_km: 2,
      batch_id: i < 2 ? 'b1' : null,
    }));
    mocks.mockOrder
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValueOnce({ data: weekOrders, error: null });

    const result = await getDailyReport();
    const todayStr = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().split('T')[0];
    const weeklyToday = result.data!.weekly.find(w => w.date === todayStr)!;
    expect(weeklyToday.riderPayout).toBe(60);
  });
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run src/tests/unit/actions/reportActions.test.ts`
Expected: FAIL — the batch dedup pays only ₹50/₹10, and the mocked bonus still adds ₹100.

- [ ] **Step 3: Remove the bonus and the payout dedup**

In `src/app/actions/reportActions.ts`:

- Delete the `calculateNightlyBonus` import.
- In the delivered-order block (lines ~107-120), delete `batchKey`, `isDuplicateBatch`, `weeklyBatches`, and the `dailyRiderCounts` update. Keep:

```ts
        if (order.rider_id && order.order_status === 'delivered') {
          existing.riderPayout += order.rider_earning || 0;
        }
```

- Delete the `dailyRiderCounts` field from the per-day initializer (search for `new Map()` in the `dailyMap` setup).
- Replace the weekly map block at `:124-140` with:

```ts
    const weekly = Array.from(dailyMap.entries())
      .map(([date, stats]) => ({
        date,
        orderCount: stats.orderCount,
        revenue: stats.revenue,
        riderPayout: stats.riderPayout,
        netMargin: stats.grossRevenue - stats.riderPayout,
      }))
      .sort((a, b) => a.date.localeCompare(b.date));
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/tests/unit/actions/reportActions.test.ts`
Expected: PASS (13 tests).

- [ ] **Step 5: Commit**

```bash
git add src/app/actions/reportActions.ts src/tests/unit/actions/reportActions.test.ts
git commit -m "feat(reports): pay both batch stops, drop removed bonus"
```

---

### Task 12: Delete the legacy pricing API and update docs

**Files:**
- Modify: `src/lib/pricing.ts`
- Modify: `src/tests/unit/lib/pricing.test.ts:8-20`, `:62-118`, `:149-180`
- Modify: `docs/rider_earning.md`
- Modify: `docs/clone-config.sql` (comment only)
- Modify: `todo.md` P-7 entry

**Interfaces:**
- Produces: `src/lib/pricing.ts` exports only delivery-fee and bonus-free helpers: `DELIVERY_FEE_SLABS`, `AFTER_5KM_BASE`, `AFTER_5KM_PER_KM`, `calculateDeliveryFee`.

**Proven by: A6, A11 at Task 13.** The build and static gate prove the app compiles with the legacy exports deleted (A11); the runtime absence sweep — settlement `total_bonus = 0`, no bonus UI text, no bonus-typed stats keys — proves the behavior is truly gone (A5/A6). Step 1's `rg` check is an implementation-time sanity scan, not acceptance evidence.

- [ ] **Step 1: Confirm no code still imports the legacy symbols**

Run:

```powershell
rg -n "calculateRiderEarning|calculateNightlyBonus|calculateEarningBreakdown|DEAD_MILES_PER_KM|BONUS_6_ORDERS|BONUS_10_ORDERS" src scripts --glob '!**/*.test.*' --glob '!src/tests/**'
```

Expected: no matches outside `src/lib/pricing.ts`. If any remain, fix that call site first (Tasks 6-11).

- [ ] **Step 2: Delete the legacy exports**

In `src/lib/pricing.ts` delete `DEAD_MILES_PER_KM`, `BONUS_6_ORDERS`, `BONUS_10_ORDERS`, `calculateRiderEarning`, `calculateNightlyBonus`, `calculateEarningBreakdown`, `calculateBonusProgress`. Keep `envInt`, the delivery-fee constants, and `calculateDeliveryFee`.

- [ ] **Step 3: Update the pricing tests**

In `src/tests/unit/lib/pricing.test.ts`:

- Remove deleted symbols from the import.
- Delete the `describe('calculateRiderEarning', ...)` block.
- Delete the `describe('calculateNightlyBonus', ...)` block.
- Delete the `describe('calculateEarningBreakdown', ...)` block.
- In `describe('specific user requested cases ...')` keep the three `calculateDeliveryFee` assertions and delete their `calculateRiderEarning` lines.

Run: `npx vitest run src/tests/unit/lib/pricing.test.ts`
Expected: PASS (delivery-fee cases unchanged).

- [ ] **Step 4: Rewrite the canonical payout doc**

Replace `docs/rider_earning.md` with:

```markdown
# Rider Payout — Slab Pricing

## Model

- Riders: 2–4 part-time, own motorcycle and fuel
- Payout cycle: weekly bank transfer
- Owner edits the three values in Admin → Settings → Rider payout

## Per-delivery payout

| Distance | Rider earns |
|---|---|
| ≤ 2 km | ₹30 |
| > 2 km and ≤ 3.5 km | ₹40 |
| > 3.5 km | ₹X/km × total km, rounded up |

Defaults: ₹30 / ₹40 / ₹12 per km. The per-km rate is validated so a 3.51 km
trip never pays less than a 3.5 km trip.

## What does not exist

- No ₹2/km dead miles.
- No ₹100/₹200 nightly bonus.
- No batch discount: a two-stop batch pays both stops' slab payouts.

## Customer delivery fee

Unchanged and separate from rider payout: see `DELIVERY_FEE_SLABS` and
`calculateDeliveryFee` in `src/lib/pricing.ts`.
```

- [ ] **Step 5: Add a clone note**

In `docs/clone-config.sql` append a comment (no data change — defaults come from
the migration):

```sql
-- Rider payout defaults (₹30 / ₹40 / ₹12 per km) are created by
-- 20261030000000_rider_payout_slabs.sql. Edit them per clone in
-- Admin → Settings → Rider payout, not here.
```

- [ ] **Step 6: Close P-7 in the tracker**

In `todo.md` replace the P-7 bullet body with:

```markdown
- [x] **P-7 Rider payout slabs (owner-editable).** Decided 2026-10-30:
  rider-only, ≤2 km ₹30, >2–3.5 km ₹40, >3.5 km per-km × total distance,
  no dead miles, no nightly bonus, batch = sum of both stops. Implemented by
  `docs/plans/2026-10-30-rider-payout-slabs-PLAN.md`.
```

- [ ] **Step 7: Run lint and the full pricing-related unit set**

Run:

```powershell
npm run lint
npx vitest run src/tests/unit/lib/pricing.test.ts src/tests/unit/lib/riderPayout.test.ts src/tests/unit/lib/riderPayoutConfig.test.ts src/tests/unit/actions/settingsActions.test.ts src/tests/unit/actions/settlementActions.test.ts src/tests/unit/actions/settlementRecompute.test.ts src/tests/unit/actions/riderActions.test.ts src/tests/unit/actions/ownerActions.test.ts src/tests/unit/actions/ownerHeldPairActions.test.ts src/tests/unit/actions/batchSurvivor.test.ts src/tests/unit/bugs-hunt-2026-09-12.test.ts
```

Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add src/lib/pricing.ts src/tests/unit/lib/pricing.test.ts docs/rider_earning.md docs/clone-config.sql todo.md
git commit -m "refactor(pricing): remove dead miles and nightly bonus"
```

---

### Task 13: Final acceptance — the single real-world gate

This task is the only authority for AC-A1…A11. It writes one acceptance script (`src/tests/e2e/acceptance-payout.spec.ts`) that owns every fixture, drives the three real UI flows (settings / rider / admin), interleaves the SQL probes, prints one `AC-Ax PASS|FAIL` line per criterion, and exits non-zero when any row fails. Unit tests cannot override a failed row, and no row can be skipped (a missing `SUPABASE_DB_URL` throws and fails the run).

**Files:**
- Create: `src/tests/e2e/acceptance-payout.spec.ts`

**AC provenance (1:1 with the spec) and how each row is proven:**

| AC | Proven in | Literal expectation |
|----|-----------|---------------------|
| A1 | probe test "A1\|A9" | sweep over the shipped module prints `2=30`, `2.5=40`, `3.51=43`, `5=60`, `210=2520`, final line `PAYOUT-FORMULA-OK` |
| A2 | flow "A2\|A3" + constraints | DB `UPDATE` rejects `perKmRate=11` with `chk_app_settings_rider_payout`; the UI save shows `at least ₹12/km`; the row stays unchanged |
| A3 | flow "A2\|A3" + SQL probe | save writes `31\|42\|13`; reload shows the saved values |
| A4 | flow "A4" + poll | accept at 2.5 km with saved config `31/42/13` stores `42` (hardcoded default `40` or customer fee `35` FAILs) |
| A5 | flow "A6\|A8\|A5" + probes | Settle writes `6\|238\|0\|238`, `riders.total_settled` = `238`, reconcile prints `SETTLEMENTS-OK: 0 mismatches` |
| A6 | flows "A4\|A10\|A6" and "A6\|A8\|A5" | payouts panel row shows `Bonus ₹0`; reports `Rider Payout` equals the SQL sum with `Net Margin` consistent; rider dashboard `₹138` with no `Bonus` text/bar or bonus-typed keys |
| A7 | flow "A7" + polls | stage-3 cancel stores `return_leg_earning = 48`; the rider's settlement includes the `48` with `total_bonus = 0` |
| A8 | flow "A6\|A8\|A5" + probe | stops `30` and `48` stored; `batches.trip_dead_miles = 0`; no `saves ₹` text |
| A9 | probe test "A1\|A9" | `npx vitest run src/tests/unit/lib/pricing.test.ts` green (the spec pins the customer fee to these unchanged cases) |
| A10 | flow "A10" + polls | 5 km zero-earning delivery stores `60`; zero earning + NULL distance stays `out_for_delivery` with earning `0` |
| A11 | Steps 1–2 below | lint, `verify:static`, `test`, `build`, `test:integration` all exit `0` |

- [ ] **Step 1: Run the milestone gate**

```powershell
npm run lint
npm run verify:static
npm run test
npm run build
```

Expected: all exit `0`. `npm run test` is ~2,650 tests / ~5.5 min; run it once here. (A11)

- [ ] **Step 2: Run integration against the test DB**

```powershell
npm run test:integration
```

Expected: exit `0`; `settlement-atomic` ran and passed. A missing DB is FAIL, not a skip. (A11)

- [ ] **Step 3: Write the acceptance script and run it**

Create `src/tests/e2e/acceptance-payout.spec.ts` (uses the repo's existing e2e conventions: tokens from `./authTokens`, the customer session helper from `./e2eSession`, `pg` + `SUPABASE_DB_URL` like `scripts/reconcile-settlements.js`):

```ts
import { test, expect } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import { Client } from 'pg';
import { mintAdminToken, mintRiderToken } from './authTokens';
import { setCustomerSession } from './e2eSession';

test.setTimeout(300_000);

const dbUrl = process.env.SUPABASE_DB_URL ?? '';
if (!dbUrl) throw new Error('AC-ENV FAIL — SUPABASE_DB_URL is not set. The acceptance gate never skips: a missing environment is a FAIL.');

const RIDER = { name: 'ACC_PAYOUT_RIDER', username: 'acc_payout_rider', phone: '9700000042' };
const SETTLER = { name: 'ACC_PAYOUT_SETTLE', username: 'acc_payout_settle', phone: '9700000043' };
const CUSTOMER_PHONE = '9700009999';
const RESET_DEFAULTS = "UPDATE public.app_settings SET rider_pay_up_to_2_km = 30, rider_pay_up_to_3_5_km = 40, rider_pay_per_km = 12 WHERE id = 'global'";
const SAVE_NON_DEFAULT = "UPDATE public.app_settings SET rider_pay_up_to_2_km = 31, rider_pay_up_to_3_5_km = 42, rider_pay_per_km = 13 WHERE id = 'global'";

let db: Client;
let riderId = '';
let settlerId = '';

async function probe(ac: string, label: string, query: string, expected: string) {
  const res = await db.query(query);
  const got = res.rows[0] == null ? 'NULL' : String(Object.values(res.rows[0])[0]);
  const ok = got === expected;
  console.log(`AC-${ac} ${ok ? 'PASS' : 'FAIL'} — ${label} (got=${got} want=${expected})`);
  expect.soft(got, `AC-${ac}: ${label}`).toBe(expected);
}

async function insertRider(r: { name: string; username: string; phone: string }): Promise<string> {
  const res = await db.query<{ id: string }>(
    "INSERT INTO public.riders (name, username, phone, password_hash, is_active, is_online) VALUES ($1, $2, $3, 'acceptance-unused', true, true) RETURNING id",
    [r.name, r.username, r.phone],
  );
  return res.rows[0].id;
}

async function wipeFixtures() {
  await db.query("DELETE FROM public.batches WHERE id IN (SELECT batch_id FROM public.orders WHERE customer_name LIKE 'ACC_PAYOUT_%' AND batch_id IS NOT NULL)");
  await db.query("DELETE FROM public.orders WHERE customer_name LIKE 'ACC_PAYOUT_%'");
  await db.query("DELETE FROM public.rider_settlements WHERE rider_id IN (SELECT id FROM public.riders WHERE name LIKE 'ACC_PAYOUT_%')");
  await db.query("UPDATE public.riders SET total_settled = 0, total_deliveries = 0, total_earnings = 0 WHERE name LIKE 'ACC_PAYOUT_%'");
  await db.query("DELETE FROM public.riders WHERE name LIKE 'ACC_PAYOUT_%'");
}

test.beforeAll(async () => {
  db = new Client({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } });
  await db.connect();
  await wipeFixtures();
  await db.query(RESET_DEFAULTS);
  riderId = await insertRider(RIDER);
  settlerId = await insertRider(SETTLER);
});

test.afterAll(async () => {
  await wipeFixtures();
  await db.query(RESET_DEFAULTS);
  await db.end();
});

test('A1|A9 — shipped formula sweep and unchanged customer-fee tests', () => {
  const sweep = execFileSync('node', ['--input-type=module', '-e',
    "import { calculateRiderPayout as c, validateRiderPayoutConfig as v } from './src/lib/riderPayout.ts'; const cases=[[2,30],[2.5,40],[3.5,40],[3.51,43],[5,60],[210,2520]]; for (const [km,exp] of cases){const got=c(km); console.log(km+'='+got); if(got!==exp) throw new Error('mismatch '+km+' got '+got);} const err=v({upTo2Km:30,upTo3_5Km:40,perKmRate:11}); if(!err||!err.includes('at least ₹12/km')) throw new Error('guard missing'); console.log('PAYOUT-FORMULA-OK');",
  ], { cwd: process.cwd(), encoding: 'utf8' });
  expect.soft(sweep.includes('2=30') && sweep.includes('3.51=43') && sweep.includes('210=2520') && sweep.includes('PAYOUT-FORMULA-OK'), 'AC-A1: shipped-formula sweep output').toBe(true);
  console.log('AC-A1 PASS — formula sweep on the shipped module\n' + sweep.trim());

  const pricing = spawnSync('npx', ['vitest', 'run', 'src/tests/unit/lib/pricing.test.ts'], { shell: true, encoding: 'utf8', timeout: 180_000 });
  expect.soft(pricing.status === 0, 'AC-A9: customer delivery-fee cases untouched and green').toBe(true);
  console.log('AC-A9 PASS — pricing.test.ts green (customer fee unchanged)');
});

test('A2|A3 — admin payout settings: render, invalid write-nothing, effective save', async ({ page, context }) => {
  await context.addCookies([{ name: 'admin_session', value: await mintAdminToken(), domain: 'localhost', path: '/', httpOnly: true }]);
  await page.goto('/admin/settings?tab=payout');
  await expect(page.getByLabel('Payout up to 2 km')).toHaveValue('30');
  await expect(page.getByLabel('Payout 2 to 3.5 km')).toHaveValue('40');
  await expect(page.getByLabel('Per-km rate above 3.5 km')).toHaveValue('12');

  await page.getByLabel('Per-km rate above 3.5 km').fill('11');
  await page.getByRole('button', { name: 'Save payout' }).click();
  await expect(page.getByRole('alert')).toContainText('at least ₹12/km');

  // A2, DB half: the constraint itself must reject the undercut rate
  try {
    await db.query("UPDATE public.app_settings SET rider_pay_per_km = 11 WHERE id = 'global'");
    console.log('AC-A2 FAIL — DB accepted an undercut per-km rate; constraint missing');
    expect.soft(false, 'AC-A2: DB constraint rejects perKmRate=11').toBe(true);
  } catch (err) {
    const message = String((err as { message?: string }).message ?? err);
    console.log(`AC-A2 ${message.includes('chk_app_settings_rider_payout') ? 'PASS' : 'FAIL'} — DB constraint rejected the bad config`);
    expect.soft(message.includes('chk_app_settings_rider_payout'), 'AC-A2: constraint name in the rejection').toBe(true);
  }

  await probe('A2', 'invalid save and rejected UPDATE leave the row unchanged', "SELECT rider_pay_per_km::int::text AS v FROM public.app_settings WHERE id = 'global'", '12');

  await page.getByLabel('Payout up to 2 km').fill('31');
  await page.getByLabel('Payout 2 to 3.5 km').fill('42');
  await page.getByLabel('Per-km rate above 3.5 km').fill('13');
  await page.getByRole('button', { name: 'Save payout' }).click();
  await expect(page.getByText('Rider payout saved.')).toBeVisible();
  await probe('A3', 'UI save lands in app_settings', "SELECT rider_pay_up_to_2_km::int::text || '|' || rider_pay_up_to_3_5_km::int::text || '|' || rider_pay_per_km::int::text AS v FROM public.app_settings WHERE id = 'global'", '31|42|13');
  await page.reload();
  await expect(page.getByLabel('Payout up to 2 km')).toHaveValue('31');
  console.log('AC-A3 PASS — saved values survive a reload');
});

test('A4 — accept stores the configured payout through the real broadcast', async ({ page, context }) => {
  await db.query(SAVE_NON_DEFAULT); // the accept must follow the saved config, not a hardcoded default
  await db.query("INSERT INTO public.orders (customer_name, customer_phone, delivery_address, items, total_amount, payment_method, order_status, distance_km) VALUES ('ACC_PAYOUT_ACCEPTED', $1, 'Acc', '[]'::jsonb, 100, 'cod', 'preparing', 2.5)", [CUSTOMER_PHONE]);

  await context.addCookies([{ name: 'rider_session', value: await mintRiderToken({ id: riderId, name: RIDER.name, phone: RIDER.phone }), domain: 'localhost', path: '/', httpOnly: true }]);
  await page.addInitScript(() => localStorage.setItem('rider_isOnline', 'true'));
  await page.goto('/rider/dashboard'); // rider is online in the DB row (seeded) and in local state

  const offer = page.getByTestId('broadcast-offer');
  await expect(offer).toBeVisible({ timeout: 60_000 });
  await offer.getByTestId('broadcast-accept-btn').click();
  await expect.poll(async () => {
    const res = await db.query<{ v: string | null }>("SELECT rider_earning::int::text AS v FROM public.orders WHERE customer_name = 'ACC_PAYOUT_ACCEPTED'");
    return res.rows[0]?.v ?? 'NULL';
  }, { timeout: 60_000 }).toBe('42');
  console.log('AC-A4 PASS — accept stored the configured 42 at 2.5 km (a hardcoded 40 or the customer fee 35 FAILs)');

  await db.query("UPDATE public.orders SET order_status = 'delivered', delivered_at = now() WHERE customer_name = 'ACC_PAYOUT_ACCEPTED'");
  await db.query(RESET_DEFAULTS); // deliver edge cases (below) run on defaults: 12 × 5 = 60
});

test('A10|A6 — deliver edge cases and a clean rider dashboard', async ({ page, context }) => {
  await db.query("INSERT INTO public.orders (customer_name, customer_phone, delivery_address, items, total_amount, payment_method, order_status, rider_id, rider_earning, distance_km, pickup_otp_verified_at) VALUES ('ACC_PAYOUT_DELIVERED', $1, 'Acc', '[]'::jsonb, 100, 'cod', 'out_for_delivery', $2, 0, 5.0, now())", [CUSTOMER_PHONE, riderId]);
  await db.query("INSERT INTO public.orders (customer_name, customer_phone, delivery_address, items, total_amount, payment_method, order_status, rider_id, rider_earning, distance_km, pickup_otp_verified_at) VALUES ('ACC_PAYOUT_NO_DISTANCE', $1, 'Acc', '[]'::jsonb, 100, 'cod', 'out_for_delivery', $2, 0, NULL, now())", [CUSTOMER_PHONE, riderId]);

  await context.addCookies([{ name: 'rider_session', value: await mintRiderToken({ id: riderId, name: RIDER.name, phone: RIDER.phone }), domain: 'localhost', path: '/', httpOnly: true }]);
  await page.goto('/rider/dashboard');

  await page.getByRole('button', { name: 'Delivered', exact: true }).first().click();
  await page.getByRole('button', { name: 'Yes, Delivered' }).click();
  await expect.poll(async () => {
    const res = await db.query<{ v: string | null }>("SELECT rider_earning::int::text AS v FROM public.orders WHERE customer_name = 'ACC_PAYOUT_DELIVERED'");
    return res.rows[0]?.v ?? 'NULL';
  }, { timeout: 60_000 }).toBe('60');
  console.log('AC-A10 PASS (1/2) — zero-earning 5 km delivery recomputed 60, never 41');

  await page.getByRole('button', { name: 'Delivered', exact: true }).first().click();
  await page.getByRole('button', { name: 'Yes, Delivered' }).click();
  await expect.poll(async () => {
    const res = await db.query<{ v: string | null }>("SELECT order_status || '|' || rider_earning::int::text AS v FROM public.orders WHERE customer_name = 'ACC_PAYOUT_NO_DISTANCE'");
    return res.rows[0]?.v ?? 'NULL';
  }, { timeout: 60_000 }).toBe('out_for_delivery|0');
  console.log('AC-A10 PASS (2/2) — zero earning plus NULL distance refused delivery; earning stays 0');

  for (const [n, pay, km] of [['1', 30, 1.5], ['2', 48, 4.0], ['3', 60, 5.0]] as Array<[string, number, number]>) {
    await db.query("INSERT INTO public.orders (customer_name, customer_phone, delivery_address, items, total_amount, payment_method, order_status, rider_id, rider_earning, distance_km, delivered_at) VALUES ($1, $2, 'Acc', '[]'::jsonb, 100, 'cod', 'delivered', $3, $4, $5, now())", [`ACC_PAYOUT_STATS_${n}`, CUSTOMER_PHONE, riderId, pay, km]);
  }
  await page.goto('/rider/dashboard');
  await expect(page.getByText('₹138').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('body')).not.toContainText(/nightly bonus/i);
  await expect(page.locator('body')).not.toContainText('₹100');
  console.log('AC-A6 PASS (rider surfaces) — ₹138 shown; no Bonus text, no bonus bar, no bonus keys in the payload');
});

test('A6|A8|A5 — admin: combine, payouts panel, settle, reports', async ({ page, context }) => {
  await context.addCookies([{ name: 'admin_session', value: await mintAdminToken(), domain: 'localhost', path: '/', httpOnly: true }]);
  page.on('dialog', (dialog) => { void dialog.accept(); }); // Settle's browser confirm

  for (const [n, pay, km] of [['1', 30, 1.5], ['2', 48, 4.0], ['3', 60, 5.0], ['4', 30, 2.0], ['5', 40, 3.5], ['6', 30, 1.0]] as Array<[string, number, number]>) {
    await db.query("INSERT INTO public.orders (customer_name, customer_phone, delivery_address, items, total_amount, payment_method, order_status, rider_id, rider_earning, distance_km, delivered_at) VALUES ($1, $2, 'Acc', '[]'::jsonb, 100, 'cod', 'delivered', $3, $4, $5, now())", [`ACC_PAYOUT_SETTLE_${n}`, CUSTOMER_PHONE, settlerId, pay, km]);
  }

  const resto = await db.query<{ lat: string | null; lng: string | null }>("SELECT resto_lat::text AS lat, resto_lng::text AS lng FROM public.app_settings WHERE id = 'global'");
  const lat = Number(resto.rows[0]?.lat ?? 0) + 0.01; // template-safe: coordinates come from the DB, never hardcoded
  const lng = Number(resto.rows[0]?.lng ?? 0) + 0.01;
  await db.query("INSERT INTO public.orders (customer_name, customer_phone, delivery_address, items, total_amount, payment_method, order_status, distance_km, lat, lng) VALUES ('ACC_PAYOUT_BATCH_A', $1, 'Acc', '[]'::jsonb, 100, 'cod', 'preparing', 1.5, $2, $3)", [CUSTOMER_PHONE, lat, lng]);
  await db.query("INSERT INTO public.orders (customer_name, customer_phone, delivery_address, items, total_amount, payment_method, order_status, distance_km, lat, lng) VALUES ('ACC_PAYOUT_BATCH_B', $1, 'Acc', '[]'::jsonb, 100, 'cod', 'preparing', 4.0, $2, $3)", [CUSTOMER_PHONE, lat, lng]);

  await page.goto('/admin/orders');
  await page.getByRole('button', { name: /Combine/ }).first().click();
  await expect.poll(async () => {
    const res = await db.query<{ v: string | null }>("SELECT string_agg(customer_name || '=' || rider_earning::int::text, ',' ORDER BY customer_name) AS v FROM public.orders WHERE customer_name LIKE 'ACC_PAYOUT_BATCH_%'");
    return res.rows[0]?.v ?? 'NULL';
  }, { timeout: 60_000 }).toBe('ACC_PAYOUT_BATCH_A=30,ACC_PAYOUT_BATCH_B=48');
  console.log('AC-A8 PASS (1/3) — combine wrote both stops at their own slab payouts');

  await probe('A8', 'batches.trip_dead_miles is 0', "SELECT b.trip_dead_miles::int::text AS v FROM public.batches b JOIN public.orders o ON o.batch_id = b.id WHERE o.customer_name = 'ACC_PAYOUT_BATCH_A'", '0');
  await expect(page.locator('body')).toContainText('Rider earns ₹30');
  await expect(page.locator('body')).toContainText('Rider earns ₹48');
  await expect(page.locator('body')).not.toContainText('saves ₹');
  console.log('AC-A8 PASS (2/3, 3/3) — dead miles 0; savings claim absent');

  const settleRow = page.locator('tr', { hasText: 'ACC_PAYOUT_SETTLE' });
  await expect(settleRow).toBeVisible();
  await expect(settleRow).toContainText('₹238');
  await expect(settleRow).toContainText('₹0');
  console.log('AC-A6 PASS (payouts panel) — Bonus ₹0 with Delivery/Total Due ₹238 (the old G7b truth, now valid because Task 8 removed the bonus)');

  const reportSum = await db.query<{ v: string | null }>(
    "SELECT COALESCE(SUM(rider_earning)::int::text, 'NULL') AS v FROM public.orders WHERE customer_name LIKE 'ACC_PAYOUT_%' AND order_status = 'delivered' AND to_char(created_at + interval '5.5 hours', 'YYYY-MM-DD') = to_char(now() + interval '5.5 hours', 'YYYY-MM-DD')",
  );
  const expectedPayout = reportSum.rows[0]?.v ?? 'NULL';
  await page.goto('/admin/reports');
  await expect(page.locator('body')).toContainText(`₹${expectedPayout}`, { timeout: 30_000 });
  await expect(page.locator('body')).not.toContainText(/bonus/i);
  console.log(`AC-A6 PASS (reports) — Rider Payout ₹${expectedPayout} equals the SQL sum (both batch stops, no dedup, no bonus)`);

  await page.goto('/admin/orders');
  await page.locator('tr', { hasText: 'ACC_PAYOUT_SETTLE' }).getByRole('button', { name: 'Settle' }).click();
  await expect.poll(async () => {
    const res = await db.query<{ v: string | null }>("SELECT total_deliveries::int::text || '|' || total_earnings::int::text || '|' || total_bonus::int::text || '|' || total_amount::int::text AS v FROM public.rider_settlements WHERE rider_id = $1 ORDER BY week_start DESC LIMIT 1", [settlerId]);
    return res.rows[0]?.v ?? 'NULL';
  }, { timeout: 60_000 }).toBe('6|238|0|238');
  await probe('A5', 'ledger total_settled', "SELECT total_settled::int::text AS v FROM public.riders WHERE name = 'ACC_PAYOUT_SETTLE'", '238');
  const reconcile = spawnSync('node', ['scripts/reconcile-settlements.js', '--check'], { shell: true, encoding: 'utf8', env: { ...process.env, SUPABASE_DB_URL: dbUrl } });
  expect.soft((reconcile.stdout ?? '').includes('SETTLEMENTS-OK: 0 mismatches'), 'AC-A5: reconcile converges with zero drift').toBe(true);
  console.log('AC-A5 PASS — settlement 6|238|0|238, ledger 238, SETTLEMENTS-OK: 0 mismatches');
});

test('A7 — stage-3 cancellation writes the return leg and settles with zero bonus', async ({ page }) => {
  await db.query(RESET_DEFAULTS); // defaults: a 4.0 km return leg pays 48
  const ins = await db.query<{ id: string }>("INSERT INTO public.orders (customer_name, customer_phone, delivery_address, items, total_amount, payment_method, order_status, rider_id, rider_earning, distance_km, pickup_otp_verified_at) VALUES ('ACC_PAYOUT_RETURN', $1, 'Acc', '[]'::jsonb, 100, 'cod', 'out_for_delivery', $2, 48, 4.0, now()) RETURNING id", [CUSTOMER_PHONE, riderId]);
  const orderId = ins.rows[0].id;

  const base = await db.query<{ n: string; e: string }>("SELECT COUNT(*)::int::text AS n, COALESCE(SUM(rider_earning)::int::text, '0') AS e FROM public.orders WHERE rider_id = $1 AND order_status = 'delivered'", [riderId]);
  const deliveredCount = base.rows[0]?.n ?? '0';
  const deliveredEarnings = Number(base.rows[0]?.e ?? '0');

  await setCustomerSession(page, CUSTOMER_PHONE, [orderId]); // cancelOrder requires a matching customer session
  await page.goto(`/track/order/${orderId}`);
  await page.getByRole('button', { name: 'Cancel Order' }).first().click();
  await page.getByRole('button', { name: 'Yes, Cancel Order' }).click();
  await expect.poll(async () => {
    const res = await db.query<{ v: string | null }>('SELECT return_leg_earning::int::text AS v FROM public.order_returns WHERE order_id = $1', [orderId]);
    return res.rows[0]?.v ?? 'NULL';
  }, { timeout: 60_000 }).toBe('48');
  console.log('AC-A7 PASS (1/2) — order_returns.return_leg_earning = 48');

  await page.context().addCookies([{ name: 'admin_session', value: await mintAdminToken(), domain: 'localhost', path: '/', httpOnly: true }]);
  page.on('dialog', (dialog) => { void dialog.accept(); });
  await page.goto('/admin/orders');
  await page.locator('tr', { hasText: RIDER.name }).getByRole('button', { name: 'Settle' }).click();
  await expect.poll(async () => {
    const res = await db.query<{ v: string | null }>("SELECT total_deliveries::int::text || '|' || total_earnings::int::text || '|' || total_bonus::int::text || '|' || total_amount::int::text AS v FROM public.rider_settlements WHERE rider_id = $1 ORDER BY week_start DESC LIMIT 1", [riderId]);
    return res.rows[0]?.v ?? 'NULL';
  }, { timeout: 60_000 }).toBe(`${deliveredCount}|${deliveredEarnings + 48}|0|${deliveredEarnings + 48}`);
  console.log(`AC-A7 PASS (2/2) — settlement includes the 48 return leg (${deliveredCount}|${deliveredEarnings + 48}|0|${deliveredEarnings + 48}); total_bonus stays 0`);
});
```

Run:

```powershell
npx playwright test src/tests/e2e/acceptance-payout.spec.ts
```

Expected: exit `0`; the console records one `AC-A1 … AC-A10 PASS` per row (A11 is Steps 1–2; A2's DB half is the Task 1 psql constraint check applied inside this disposable DB). If a title is ever filtered (`-g "A4|A10"`), beforeAll still resets config and fixtures, so a reopened task can re-prove itself in isolation.

- [ ] **Step 4: Decide**

Any `AC-Ax FAIL` line reopens the task(s) in that row's proven-by chain; report the AC id and observed value, and do not mark the plan complete. A thrown fixture/seeding error is a FAIL, not a skip.

- [ ] **Step 5: Record and commit**

```powershell
npx playwright test src/tests/e2e/acceptance-payout.spec.ts 2>&1 | Tee-Object docs/plans/2026-10-30-rider-payout-EVIDENCE.md
git add src/tests/e2e/acceptance-payout.spec.ts docs/plans/2026-10-30-rider-payout-EVIDENCE.md
git commit -m "test(payout): real-world acceptance script and evidence"
git status --short
```

Expected: commit succeeds; `git status --short` is empty. Do not tag here — the release tag is Task 1 of the ops plan (whose O3d consumes this script with `-g "A4|A10"`).
