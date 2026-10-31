# Trial Polish Implementation Plan (Workstreams A–D)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the four 2026-10-31 trial-polish workstreams — (A) deploy-checklist documentation, (B) owner-editable delivery fees + operating hours via a new admin "Delivery & fees" settings tab, (C) audited owner delivery override (P-8), and (D) the pickup-code handover flip (rider shows code, owner verifies) — each verified by REAL behavior evidence (real DB integration tests + Playwright browser flows), not lint-only gates.

**Architecture:** All fee math lives in one pure module (`src/lib/deliveryFee.ts`, mirror of `src/lib/riderPayout.ts`) with env-backed defaults; a DB-backed config reader (`src/lib/deliveryFeeConfig.ts`, mirror of `riderPayoutConfig.ts`) loads the five admin-tunable fee columns and is threaded through the three `calculateDeliveryFee` call sites (orderActions server-authoritative, distanceActions quote, CheckoutForm preview via server→client prop). `src/lib/pricing.ts` becomes a backward-compatible shim so existing importers/tests keep compiling. Owner-override reuses the rider `deliver_order` RPC settlement path with an audit stamp; the OTP flip extracts one shared verify core in `riderActions.server.ts` consumed by both rider-enters and owner-enters actions, and swaps the two UI panels' directions. Migrations are additive and restaurant-neutral; `scripts/apply_migrations.mjs` uses an explicit file array (append paths), and `src/types/database.types.ts` is hand-appended (repo precedent, regen note at line ~677).

**Tech Stack:** Next.js 16 App Router (server components, `'use server'` action modules, `revalidatePath` inside actions — Next-16 conventions verified: verified against node_modules/next 16.3.8 + context7 /vercel/next.js docs; async `searchParams` Promise unchanged). Supabase Postgres (RLS, service-role server actions, additive migrations), Vitest (unit + real-DB integration), Playwright (smoke + full E2E with real browser flows).

---

## §0 Goal-session behavior-verification criteria (VC-1…VC-6)

**Rule: lint/typecheck/static gates are hygiene only — they NEVER count as behavior evidence.** Every criterion below is proven by (a) a real-DB Vitest integration test that reads/writes the actual test Supabase and asserts DB rows, and/or (b) a Playwright run that drives a real page in Chromium and asserts visible DOM. Evidence lives in Task 18's suite + spec files; each cell states the concrete assertion.

| VC | Behavior (real-world) | Evidence (test → assertion) |
|----|----------------------|------------------------------|
| **VC-1** Owner sets fees → quotes AND checkout charge AND customer-visible bill all use the DB values | Real DB: set `app_settings` fee columns to 40/50/60/20/9 → fee for 2.5 km = **50** (not default 35); browser: `/checkout` Bill shows ₹ for a saved address card at that slab; browser: admin form save → round-trip same values | `src/tests/integration/trial-polish-behavior.test.ts` (Task 18): SQL update → `quoteOrder({…lat/lng 2.5km…})` → `data.delivery_fee===50` → SQL restore defaults. `src/tests/e2e/checkout-fee-display.spec.ts` (Task 18): bill row + saved-card badge show custom fee. `src/tests/e2e/acceptance-settings-delivery.spec.ts` (Task 9, full-suite only): admin save → re-open shows saved numbers |
| **VC-2** Hours gate blocks real orders outside the window and is admin-writable | Real DB: write hours that EXCLUDE now via `updateOperatingHours` → `createOrder` returns exactly `'Restaurant is currently closed. Please check operating hours.'`; same-day window enforced; `open===close` refused (400) | Task 18 integration test: update → createOrder → error string → restore `null` hours. `orderActions.quote.test.ts` new stubbed row test (Task 6) pins the gate before route fetch (no Google dependency) |
| **VC-3** Override credits rider exactly once + audit stamp + retry is idempotent | Real DB: seed out_for_delivery order with verified pickup proof + far rider GPS → `ownerConfirmDelivery` → DB asserts `order_status='delivered'`, `delivery_override_at/reason/by` stamped, `rider_earning` set, `riders` aggregates moved once (earnings_today/total_deliveries) → **retry returns success and changes NOTHING** | Task 18 integration test: two calls, snapshot `riders` row + order row after first, assert deep-equal after second; refusal cases (short reason / no proof / no rider / wrong status) touch nothing |
| **VC-4** Flip: rider READS code (never types it), owner VERIFY it; DB still stores hash-only (VC-2.4a) | Real DB: `issuePickupOtpForOrder` → `getRiderPickupOtp` (rider auth) returns plaintext → `verifyPickupOtpByOwner` flips status+proof WITHOUT `rider_started_at`; `otp_code` remains 64-hex hash; wrong code → attempts+lockout; other-rider read refused | Task 18 integration test asserts all above + `'Not your order'` for other rider + hash regex + lockout record. Browser: `src/tests/e2e/order-lifecycle-hardening.spec.ts` rewritten (Task 17) drives rider screen showing code (no input) → owner verify panel |
| **VC-5** Admin "Delivery & fees" tab actually persists and validates | Browser (acceptance spec, Task 9): enter non-monotonic fees → inline error, DB unchanged (SQL assert); enter valid fees + hours → toast + DB row matches; sloppy HH:MM refuse | Component tests assert form behavior; e2e asserts persistence + SQL readback |
| **VC-6** Rider delivery path invariance (no regression from flip/override work) | `markOrderAsDeliveredRider` guards unchanged for rider (hash compare, 0.2 km GPS, stop-1-first, earning rule); `deliver_order` RPC untouched; rider still gets `rider_started_at` on rider-verify path | Existing suites stay green unmodified: `riderActions.test.ts`, `vc-5.2-delivery-proof.test.ts`, `pickupOtpActions.test.ts`, `vc-2.4-pickup-otp-hardening.test.ts`, `ownerPickupOtp.test.ts`. Task 14 unit tests pin `setRiderStartedAt:true` only for rider path |

**Final gate (session end / pre-merge):** `npm run lint` + `npm run verify:static` + `npm run test` + `npm run build` (Tier 3, AGENTS.md) **AND** `npx vitest run src/tests/integration/trial-polish-behavior.test.ts` (Task 18, requires test Supabase env) **AND** `npm run test:e2e:smoke` **AND** full `npx playwright test src/tests/e2e/order-lifecycle-hardening.spec.ts`. Integration DB gating mirrors `src/tests/integration/cod/owner-lifecycle.test.ts` (skips with an explicit loud skip reason when DB env absent — never silently).

**Constraints (from AGENTS.md):** do not touch `src/lib/razorpay.ts` or `src/lib/auth.ts`; `.planning/` read-only; migrations additive + restaurant-neutral (no coords/brand names — per-clone data → `docs/clone-config.sql`); every task = Tier-1 verification (`npm run lint` + `npx vitest run <touched tests>`) then commit `feat(trial-polish): …`.

---

### Task 0: Workstream A — deploy-checklist owner-alerts copy

**Files:**
- Modify: `docs/DEPLOY-CHECKLIST.md:75-77` (insert after the `### Pricing` block's two bullets)

- [ ] **Step 1: Insert copies after Pricing block.** Keep existing two bullets untouched; directly after them (still under `### Pricing`), add:

```markdown
- Delivery fees are admin-tunable at runtime under **Admin → Settings → Delivery & fees** (5 slabs incl. after-5 base/per-km). The `DELIVERY_FEE_*` envs stay as boot-strap fallbacks: unset env = DB defaults (30/35/45 + 15/7), DB row wins after first save. Hours are set on the same tab — `open_time`/`close_time` blank = always open; set values gate checkout server-side.
### Owner order alerts (2026-10-31)
- Owner delivery override exists for the stale-GPS corner case: **Dispatched card → Override → reason ≥ 3 chars** — the rider is credited once and the audit triple (`delivery_override_at/reason/by`) lands on the order. Use only when the rider is genuinely at the door; normal path stays rider-tap Delivered (server enforces ≤ 0.2 km from the delivery pin).
- Pickup handover is flipped: the **restaurant shows the code** (owner card panel), the **rider verifies it** (rider app shows the code, owner types it). Codes are hashed in DB (`otp_code`) + AES-GCM sealed copy (`otp_code_enc`); 3 wrong owner attempts lock the panel for a few minutes.
```

- [ ] **Step 2: Verify** — `git diff docs/DEPLOY-CHECKLIST.md` shows only the insertion; no `.planning/` path referenced.
- [ ] **Step 3: Commit** — `git add docs/DEPLOY-CHECKLIST.md && git commit -m "docs(trial-polish): add owner order alerts to deploy checklist"`

---

### Task 1: Workstream B — migration `delivery_fee_settings.sql` + registration + types

**Files:**
- Create: `supabase/migrations/20261031000000_delivery_fee_settings.sql`
- Modify: `scripts/apply_migrations.mjs` (append path to explicit `files` array)
- Modify: `src/types/database.types.ts` (`app_settings` Row/Insert/Update blocks, lines ~142-180)

- [ ] **Step 1: Write the migration** (mirrors `20261030000000_rider_payout_slabs.sql` shape — additive, restaurant-neutral, `DO $$` constraint guard):

```sql
-- Workstream B: owner-tunable delivery fee slabs (app_settings, restaurant-neutral).
-- Defaults mirror src/lib/deliveryFee.ts DEFAULT_DELIVERY_FEE_CONFIG (30/35/45 + 15/7).
ALTER TABLE public.app_settings
  ADD COLUMN IF NOT EXISTS delivery_fee_upto_2_km NUMERIC(10,2) NOT NULL DEFAULT 30,
  ADD COLUMN IF NOT EXISTS delivery_fee_upto_3_km NUMERIC(10,2) NOT NULL DEFAULT 35,
  ADD COLUMN IF NOT EXISTS delivery_fee_upto_5_km NUMERIC(10,2) NOT NULL DEFAULT 45,
  ADD COLUMN IF NOT EXISTS delivery_fee_after_5_base NUMERIC(10,2) NOT NULL DEFAULT 15,
  ADD COLUMN IF NOT EXISTS delivery_fee_after_5_per_km NUMERIC(10,2) NOT NULL DEFAULT 7;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_app_settings_delivery_fee') THEN
    ALTER TABLE public.app_settings ADD CONSTRAINT chk_app_settings_delivery_fee CHECK (
      delivery_fee_upto_2_km >= 0 AND delivery_fee_upto_2_km <= 10000
      AND delivery_fee_upto_3_km >= 0 AND delivery_fee_upto_3_km <= 10000
      AND delivery_fee_upto_5_km >= 0 AND delivery_fee_upto_5_km <= 10000
      AND delivery_fee_after_5_base >= 0 AND delivery_fee_after_5_base <= 10000
      AND delivery_fee_after_5_per_km >= 0 AND delivery_fee_after_5_per_km <= 10000
      AND delivery_fee_upto_2_km <= delivery_fee_upto_3_km
      AND delivery_fee_upto_3_km <= delivery_fee_upto_5_km
    );
  END IF;
END $$;

COMMENT ON COLUMN public.app_settings.delivery_fee_upto_2_km IS 'Customer delivery fee for distances <= 2 km (owner-tunable, whole rupees)';
COMMENT ON COLUMN public.app_settings.delivery_fee_upto_3_km IS 'Customer delivery fee for distances <= 3 km (owner-tunable)';
COMMENT ON COLUMN public.app_settings.delivery_fee_upto_5_km IS 'Customer delivery fee for distances <= 5 km (owner-tunable)';
COMMENT ON COLUMN public.app_settings.delivery_fee_after_5_base IS 'Flat rupee base for distances beyond 5 km';
COMMENT ON COLUMN public.app_settings.delivery_fee_after_5_per_km IS 'Per-km rate (ceiled distance) for distances beyond 5 km';
```

- [ ] **Step 2: Register** in `scripts/apply_migrations.mjs` — locate the tail of the array (grep `20261030` in it; last entry currently `20261030000001_deliver_order_credits_earning.sql`) and append after it:

```js
  'supabase/migrations/20261031000000_delivery_fee_settings.sql',
```

- [ ] **Step 3: Hand-append types.** In `src/types/database.types.ts`, inside `app_settings` Row (anchor: after `delivery_enabled: boolean | null`) add five fields typed NUMERIC→`string` (Supabase gen-types numbers NUMERIC(10,2) as string — these are money, never do arithmetic on them raw):

```ts
export interface AppSettingsFeePatch {
  delivery_fee_after_5_base: string
  delivery_fee_after_5_per_km: string
  delivery_fee_upto_2_km: string
  delivery_fee_upto_3_km: string
  delivery_fee_upto_5_km: string
}
```

Apply as fields on `Row` (required, `NOT NULL`) and on `Insert`/`Update` (`?:`). In Update closures write them as generalized fields: `delivery_fee_after_5_base?: string | null` etc. is NOT valid here — the migration says `NOT NULL DEFAULT`, so Update is `?: string` without `null`. Directly edit the three blocks; do NOT regenerate.
- [ ] **Step 4: Verify Tail 1** — `npm run lint` (types compile).
- [ ] **Step 5: Commit** — `git add supabase/migrations/20261031000000_delivery_fee_settings.sql scripts/apply_migrations.mjs src/types/database.types.ts && git commit -m "feat(trial-polish): add owner-tunable delivery fee slabs to app_settings"`

---

### Task 2: `src/lib/deliveryFee.ts` — pure fee math + validation (clone of riderPayout) — TDD

**Files:**
- Create: `src/lib/deliveryFee.ts`
- Test: `src/tests/unit/lib/deliveryFee.test.ts`

- [ ] **Step 1: Write the failing test** (behavior pins: boundary math, the 5.0001→57 cliff, config injection, monotonic validation, per-field row fallback):

```ts
import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), log: vi.fn() },
}));

import {
  calculateDeliveryFee,
  validateDeliveryFeeConfig,
  deliveryFeeConfigFromRow,
  DEFAULT_DELIVERY_FEE_CONFIG,
  type DeliveryFeeConfig,
} from '@/lib/deliveryFee';

describe('calculateDeliveryFee', () => {
  it('pays the <=2 km slab at and below 2 km', () => {
    expect(calculateDeliveryFee(0)).toBe(30);
    expect(calculateDeliveryFee(2)).toBe(30);
  });
  it('pays the 2-3 km slab above 2 km and at 3 km', () => {
    expect(calculateDeliveryFee(2.01)).toBe(35);
    expect(calculateDeliveryFee(3)).toBe(35);
  });
  it('pays the 3-5 km slab above 3 km and at 5 km', () => {
    expect(calculateDeliveryFee(3.01)).toBe(45);
    expect(calculateDeliveryFee(5)).toBe(45);
  });
  it('after 5 km: base + ceiled-distance * perKm (the 5.1 -> 57 cliff)', () => {
    expect(calculateDeliveryFee(5.53)).toBe(57); // 15 + ceil(5.53)*7
    expect(calculateDeliveryFee(7.2)).toBe(64); // 15 + ceil(7.2)*7
  });
  it('uses an injected config end to end', () => {
    const cfg: DeliveryFeeConfig = { upTo2Km: 40, upTo3Km: 50, upTo5Km: 60, after5Base: 20, after5PerKm: 9 };
    expect(calculateDeliveryFee(1, cfg)).toBe(40);
    expect(calculateDeliveryFee(2.5, cfg)).toBe(50);
    expect(calculateDeliveryFee(4, cfg)).toBe(60);
    expect(calculateDeliveryFee(5.53, cfg)).toBe(56); // 20 + ceil(5.53)*9 = 20+36
  });
  it('throws RangeError for non-finite or negative distances (HUNT-M09 parity)', () => {
    expect(() => calculateDeliveryFee(-1)).toThrow(RangeError);
    expect(() => calculateDeliveryFee(Number.NaN)).toThrow(RangeError);
    expect(() => calculateDeliveryFee(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe('validateDeliveryFeeConfig', () => {
  it('accepts the defaults', () => {
    expect(validateDeliveryFeeConfig(DEFAULT_DELIVERY_FEE_CONFIG)).toBeNull();
  });
  it('requires whole rupees in range 1..10000 for the four positive fields', () => {
    for (const bad of [{ upTo2Km: 0 }, { upTo2Km: 30.5 }, { upTo3Km: 10001 }]) {
      const cfg = { ...DEFAULT_DELIVERY_FEE_CONFIG, ...bad } as DeliveryFeeConfig;
      const err = validateDeliveryFeeConfig(cfg);
      expect(err).toMatch(/whole number/i);
    }
  });
  it('allows after5Base 0 (free beyond 5 km) but bounds it', () => {
    expect(validateDeliveryFeeConfig({ ...DEFAULT_DELIVERY_FEE_CONFIG, after5Base: 0 })).toBeNull();
    expect(validateDeliveryFeeConfig({ ...DEFAULT_DELIVERY_FEE_CONFIG, after5Base: -1 })).toBeTruthy();
  });
  it('rejects a non-monotonic ladder', () => {
    const err = validateDeliveryFeeConfig({ ...DEFAULT_DELIVERY_FEE_CONFIG, upTo2Km: 40, upTo3Km: 35 });
    expect(err).toMatch(/monotonic|increas/i);
  });
  it('rejects a per-km rate <= 0', () => {
    expect(validateDeliveryFeeConfig({ ...DEFAULT_DELIVERY_FEE_CONFIG, after5PerKm: 0 })).toBeTruthy();
  });
});

describe('deliveryFeeConfigFromRow', () => {
  it('maps DB column names to config', () => {
    const row = {
      delivery_fee_upto_2_km: '40', delivery_fee_upto_3_km: '50', delivery_fee_upto_5_km: '60',
      delivery_fee_after_5_base: '20', delivery_fee_after_5_per_km: '9',
    };
    expect(deliveryFeeConfigFromRow(row)).toEqual({ upTo2Km: 40, upTo3Km: 50, upTo5Km: 60, after5Base: 20, after5PerKm: 9 });
  });
  it('falls back per-field to defaults for null/missing/negative values', () => {
    expect(deliveryFeeConfigFromRow(null)).toEqual(DEFAULT_DELIVERY_FEE_CONFIG);
    expect(deliveryFeeConfigFromRow({ delivery_fee_upto_2_km: '40' })).toEqual({
      ...DEFAULT_DELIVERY_FEE_CONFIG,
      upTo2Km: 40,
    });
    expect(deliveryFeeConfigFromRow({ delivery_fee_upto_2_km: '-5' })).toEqual(DEFAULT_DELIVERY_FEE_CONFIG);
  });
});
```

- [ ] **Step 2: Run to verify FAIL** — `npx vitest run src/tests/unit/lib/deliveryFee.test.ts` → module not found.
- [ ] **Step 3: Implement** `src/lib/deliveryFee.ts` (envInt lives HERE — pricing.ts shim imports from here, avoiding a circular import):

```ts
import { logger } from '@/lib/logger';

export interface DeliveryFeeConfig {
  upTo2Km: number;
  upTo3Km: number;
  upTo5Km: number;
  after5Base: number;
  after5PerKm: number;
}

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed) || parsed < 0) {
    logger.warn(`[deliveryFee] invalid ${name}="${raw}", falling back to default ${fallback}`);
    return fallback;
  }
  return parsed;
}

export const DEFAULT_DELIVERY_FEE_CONFIG: DeliveryFeeConfig = {
  upTo2Km: envInt('DELIVERY_FEE_UPTO_2KM', 30),
  upTo3Km: envInt('DELIVERY_FEE_UPTO_3KM', 35),
  upTo5Km: envInt('DELIVERY_FEE_UPTO_5KM', 45),
  after5Base: envInt('AFTER_5KM_BASE', 15),
  after5PerKm: envInt('AFTER_5KM_PER_KM', 7),
};

const MAX_FEE_VALUE = 10000;

function pick(rowValue: unknown, fallback: number): number {
  const n = Number(rowValue);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function calculateDeliveryFee(
  distanceKm: number,
  config: DeliveryFeeConfig = DEFAULT_DELIVERY_FEE_CONFIG,
): number {
  if (typeof distanceKm !== 'number' || !Number.isFinite(distanceKm) || distanceKm < 0) {
    throw new RangeError(`Invalid delivery distance: ${distanceKm}. Distance must be a non-negative finite number.`);
  }
  if (distanceKm <= 2) return config.upTo2Km;
  if (distanceKm <= 3) return config.upTo3Km;
  if (distanceKm <= 5) return config.upTo5Km;
  return config.after5Base + Math.ceil(distanceKm) * config.after5PerKm;
}

export function validateDeliveryFeeConfig(config: DeliveryFeeConfig): string | null {
  const isWholeInRange = (n: number) => Number.isInteger(n) && n >= 0 && n <= MAX_FEE_VALUE;
  if (!isWholeInRange(config.upTo2Km)) return 'Fee up to 3 km must be a whole number between ₹0 and ₹10,000.';
  if (!isWholeInRange(config.upTo3Km)) return 'Fee up to 3 km must be a whole number between ₹0 and ₹10,000.';
  if (!isWholeInRange(config.upTo5Km)) return 'Fee up to 5 km must be a whole number between ₹0 and ₹10,000.';
  if (config.after5Base < 0 || config.after5Base > MAX_FEE_VALUE || !Number.isInteger(config.after5Base)) {
    return 'After-5 km base must be a whole number between 0 and 10,000.';
  }
  if (config.after5PerKm <= 0 || config.after5PerKm > MAX_FEE_VALUE || !Number.isInteger(config.after5PerKm)) {
    return 'After-5 km per-km rate must be at least ₹1 and at most ₹10,000.';
  }
  if (config.upTo2Km > config.upTo3Km || config.upTo3Km > config.upTo5Km) {
    return 'Fee slabs must be non-decreasing: ≤2 km ≤ ≤3 km ≤ ≤5 km.';
  }
  return null;
}

export function deliveryFeeConfigFromRow(
  row: Record<string, unknown> | null | undefined,
): DeliveryFeeConfig {
  if (!row) return { ...DEFAULT_DELIVERY_FEE_CONFIG };
  return {
    upTo2Km: pick(row.delivery_fee_upto_2_km, DEFAULT_DELIVERY_FEE_CONFIG.upTo2Km),
    upTo3Km: pick(row.delivery_fee_upto_3_km, DEFAULT_DELIVERY_FEE_CONFIG.upTo3Km),
    upTo5Km: pick(row.delivery_fee_upto_5_km, DEFAULT_DELIVERY_FEE_CONFIG.upTo5Km),
    after5Base: pick(row.delivery_fee_after_5_base, DEFAULT_DELIVERY_FEE_CONFIG.after5Base),
    after5PerKm: pick(row.delivery_fee_after_5_per_km, DEFAULT_DELIVERY_FEE_CONFIG.after5PerKm),
  };
}
```

NOTE the `pick` per-field fallback semantics differ from riderPayout's whole-config fallback **by design** (one bad column must not nuke four good ones); the test above pins it.
- [ ] **Step 4: Run to verify PASS** — `npx vitest run src/tests/unit/lib/deliveryFee.test.ts` → PASS (13 tests).
- [ ] **Step 5: Commit** — `git add src/lib/deliveryFee.ts src/tests/unit/lib/deliveryFee.test.ts && git commit -m "feat(trial-polish): pure delivery-fee config math mirroring riderPayout"`

---

### Task 3: `src/lib/pricing.ts` → backward-compatible shim

**Files:**
- Modify: `src/lib/pricing.ts` (full replacement, 32→~25 lines)

- [ ] **Step 1: Replace pricing.ts** with a shim that keeps the exact exported surface (`DELIVERY_FEE_SLABS`, `AFTER_5KM_BASE`, `AFTER_5KM_PER_KM`, `calculateDeliveryFee`) so `pricing.test.ts` (pins those + env fallback via `vi.resetModules`) stays green:

```ts
import { calculateDeliveryFee, DEFAULT_DELIVERY_FEE_CONFIG } from '@/lib/deliveryFee';

export const DELIVERY_FEE_SLABS = {
  UPTO_2KM: DEFAULT_DELIVERY_FEE_CONFIG.upTo2Km,
  UPTO_3KM: DEFAULT_DELIVERY_FEE_CONFIG.upTo3Km,
  UPTO_5KM: DEFAULT_DELIVERY_FEE_CONFIG.upTo5Km,
} as const;
export const AFTER_5KM_BASE = DEFAULT_DELIVERY_FEE_CONFIG.after5Base;
export const AFTER_5KM_PER_KM = DEFAULT_DELIVERY_FEE_CONFIG.after5PerKm;

export { calculateDeliveryFee };
```

Single-responsibility note: `CheckoutForm.journeys.test.tsx:57` mocks `'@/lib/pricing'` with a 1-arg function — the extra config arg is simply ignored, so those tests keep passing as-is; `CheckoutForm.tax.test.tsx:105` mutating `DELIVERY_FEE_SLABS.UPTO_2KM = 20` goes **inert** (no more module constant read) — Task 8 fixes that test properly.
- [ ] **Step 2: Verify** — `npx vitest run src/tests/unit/lib/pricing.test.ts` → PASS; `npx vitest run src/tests/unit/components/CheckoutForm.journeys.test.tsx` → PASS (mock ignores extra arg).
- [ ] **Step 3: Commit** — `git add src/lib/pricing.ts && git commit -m "feat(trial-polish): pricing becomes a shim over deliveryFee"`

---

### Task 4: `src/lib/deliveryFeeConfig.ts` — DB-backed server reader — TDD

**Files:**
- Create: `src/lib/deliveryFeeConfig.ts`
- Test: `src/tests/unit/lib/deliveryFeeConfig.test.ts`

- [ ] **Step 1: Write the failing test** (mirror of `riderPayoutConfig.test.ts`):

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockSelect: vi.fn(),
  mockEq: vi.fn(),
  mockMaybeSingle: vi.fn(),
  mockWarn: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.mockFrom } }));
vi.mock('@/lib/logger', () => ({ logger: { warn: mocks.mockWarn, error: vi.fn(), info: vi.fn(), log: vi.fn() } }));

import { getDeliveryFeeConfig } from '@/lib/deliveryFeeConfig';
import { DEFAULT_DELIVERY_FEE_CONFIG } from '@/lib/deliveryFee';

describe('getDeliveryFeeConfig', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockFrom.mockReturnValue(mocks);
    mocks.mockSelect.mockReturnValue(mocks);
    mocks.mockEq.mockReturnValue(mocks);
  });

  it('reads the five fee columns from app_settings id=global', async () => {
    mocks.mockMaybeSingle.mockResolvedValue({
      data: { delivery_fee_upto_2_km: '40', delivery_fee_upto_3_km: '50', delivery_fee_upto_5_km: '60', delivery_fee_after_5_base: '20', delivery_fee_after_5_per_km: '9' },
      error: null,
    });
    const cfg = await getDeliveryFeeConfig();
    expect(mocks.mockFrom).toHaveBeenCalledWith('app_settings');
    expect(mocks.mockSelect).toHaveBeenCalledWith('delivery_fee_upto_2_km, delivery_fee_upto_3_km, delivery_fee_upto_5_km, delivery_fee_after_5_base, delivery_fee_after_5_per_km');
    expect(mocks.mockEq).toHaveBeenCalledWith('id', 'global');
    expect(cfg).toEqual({ upTo2Km: 40, upTo3Km: 50, upTo5Km: 60, after5Base: 20, after5PerKm: 9 });
  });

  it('falls back to defaults on a read error and warns', async () => {
    mocks.mockMaybeSingle.mockResolvedValue({ data: null, error: { message: 'boom' } });
    expect(await getDeliveryFeeConfig()).toEqual(DEFAULT_DELIVERY_FEE_CONFIG);
    expect(mocks.mockWarn).toHaveBeenCalled();
  });

  it('falls back to defaults when the row is missing', async () => {
    mocks.mockMaybeSingle.mockResolvedValue({ data: null, error: null });
    expect(await getDeliveryFeeConfig()).toEqual(DEFAULT_DELIVERY_FEE_CONFIG);
  });

  it('falls back to defaults when the query throws and warns', async () => {
    mocks.mockMaybeSingle.mockRejectedValue(new Error('network'));
    expect(await getDeliveryFeeConfig()).toEqual(DEFAULT_DELIVERY_FEE_CONFIG);
    expect(mocks.mockWarn).toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run to verify FAIL** — `npx vitest run src/tests/unit/lib/deliveryFeeConfig.test.ts`.
- [ ] **Step 3: Implement** (verbatim mirror of `src/lib/riderPayoutConfig.ts` shape):

```ts
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { logger } from '@/lib/logger';
import {
  DEFAULT_DELIVERY_FEE_CONFIG,
  deliveryFeeConfigFromRow,
  type DeliveryFeeConfig,
} from '@/lib/deliveryFee';

export async function getDeliveryFeeConfig(): Promise<DeliveryFeeConfig> {
  try {
    const { data, error } = await supabaseAdmin
      .from('app_settings')
      .select('delivery_fee_upto_2_km, delivery_fee_upto_3_km, delivery_fee_upto_5_km, delivery_fee_after_5_base, delivery_fee_after_5_per_km')
      .eq('id', 'global')
      .maybeSingle();

    if (error) {
      logger.warn('[deliveryFeeConfig] read failed; using defaults', error);
      return { ...DEFAULT_DELIVERY_FEE_CONFIG };
    }

    return deliveryFeeConfigFromRow(data as Record<string, unknown> | null);
  } catch (err) {
    logger.warn('[deliveryFeeConfig] unexpected read failure; using defaults', err);
    return { ...DEFAULT_DELIVERY_FEE_CONFIG };
  }
}
```

- [ ] **Step 4: Run to verify PASS** — `npx vitest run src/tests/unit/lib/deliveryFeeConfig.test.ts` → PASS (4 tests).
- [ ] **Step 5: Commit** — `git add src/lib/deliveryFeeConfig.ts src/tests/unit/lib/deliveryFeeConfig.test.ts && git commit -m "feat(trial-polish): DB-backed delivery fee config reader"`

---

### Task 5: `updateAppSettings` — all-or-nothing fee trio→quintet validation

**Files:**
- Modify: `src/app/actions/settingsActions.ts:1-11,37-44,64-80`

- [ ] **Step 1: Extend imports + param type.** Import `validateDeliveryFeeConfig` from `@/lib/deliveryFee` at the top (next to `validateRiderPayoutConfig`), and widen the `updates` param with five fields:

```ts
export async function updateAppSettings(updates: {
  max_delivery_radius?: number;
  delivery_enabled?: boolean;
  rating_display_threshold?: number;
  rider_pay_up_to_2_km?: number;
  rider_pay_up_to_3_5_km?: number;
  rider_pay_per_km?: number;
  delivery_fee_upto_2_km?: number;
  delivery_fee_upto_3_km?: number;
  delivery_fee_upto_5_km?: number;
  delivery_fee_after_5_base?: number;
  delivery_fee_after_5_per_km?: number;
}) {
```

- [ ] **Step 2: Add the fee gate** directly after the existing payout block (`:64-80`), same all-or-nothing pattern:

```ts
  const feeKeys = [
    'delivery_fee_upto_2_km',
    'delivery_fee_upto_3_km',
    'delivery_fee_upto_5_km',
    'delivery_fee_after_5_base',
    'delivery_fee_after_5_per_km',
  ] as const;
  const providedFeeKeys = feeKeys.filter((key) => updates[key] !== undefined);
  if (providedFeeKeys.length > 0) {
    if (providedFeeKeys.length !== feeKeys.length) {
      return { success: false, error: 'All five delivery fee fields are required together.' };
    }
    const feeError = validateDeliveryFeeConfig({
      upTo2Km: updates.delivery_fee_upto_2_km as number,
      upTo3Km: updates.delivery_fee_upto_3_km as number,
      upTo5Km: updates.delivery_fee_upto_5_km as number,
      after5Base: updates.delivery_fee_after_5_base as number,
      after5PerKm: updates.delivery_fee_after_5_per_km as number,
    });
    if (feeError) return { success: false, error: feeError };
  }
```

The write itself is unchanged — `{ ...updates, updated_at }` spreads the fee columns automatically.
- [ ] **Step 3: Tests.** In `src/tests/unit/actions/settingsActions.test.ts` `describe('updateAppSettings')` add:

```ts
    it('saves all five delivery fee fields together', async () => {
      const result = await updateAppSettings({
        delivery_fee_upto_2_km: 40, delivery_fee_upto_3_km: 50, delivery_fee_upto_5_km: 60,
        delivery_fee_after_5_base: 20, delivery_fee_after_5_per_km: 9,
      });
      expect(result.success).toBe(true);
      expect(mocks.mockUpdate.mock.calls[0][0]).toMatchObject({
        delivery_fee_upto_2_km: 40, delivery_fee_upto_3_km: 50, delivery_fee_upto_5_km: 60,
        delivery_fee_after_5_base: 20, delivery_fee_after_5_per_km: 9,
      });
    },
    );

    it('rejects a partial fee update', async () => {
      const result = await updateAppSettings({ delivery_fee_upto_2_km: 40 });
      expect(result.success).toBe(false);
      expect(result.error).toBe('All five delivery fee fields are required together.');
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });

    it('rejects a non-monotonic fee ladder before any DB write', async () => {
      const result = await updateAppSettings({
        delivery_fee_upto_2_km: 60, delivery_fee_upto_3_km: 50, delivery_fee_upto_5_km: 45,
        delivery_fee_after_5_base: 20, delivery_fee_after_5_per_km: 9,
      });
      expect(result.success).toBe(false);
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });
```

- [ ] **Step 4: Verify** — `npx vitest run src/tests/unit/actions/settingsActions.test.ts` → PASS (15 tests).
- [ ] **Step 5: Commit** — `git add src/app/actions/settingsActions.ts src/tests/unit/actions/settingsActions.test.ts && git commit -m "feat(trial-polish): updateAppSettings accepts the five fee fields all-or-nothing"`

---

### Task 6: `updateOperatingHours` — admin-writable hours gate — TDD

**Files:**
- Modify: `src/app/actions/ownerActions.ts` (new export after `updateAutoRejectMinutes` at :1627-1644)
- Test: `src/tests/unit/actions/ownerActions.test.ts` (new describe near the `updateAutoRejectMinutes (P3)` block at ~:1304)

- [ ] **Step 1: Write the failing tests** (in `ownerActions.test.ts`, sibling describe):

```ts
  describe('updateOperatingHours (B2)', () => {
    it('rejects unauthorized callers without touching settings', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      const result = await updateOperatingHours('09:00', '22:00');
      expect(result.success).toBe(false);
      expect(mocks.mockFrom).not.toHaveBeenCalled();
    });

    it('requires both or neither', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      const open = await updateOperatingHours('09:00', null);
      const close = await updateOperatingHours(null, '22:00');
      expect(open.error).toContain('Both'); expect(close.error).toContain('Both');
      expect(mocks.mockFrom).not.toHaveBeenCalled();
    });

    it('enforces strict HH:MM', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      for (const bad of ['9:00', '24:00', 'ab:cd', '9:000', '0900']) {
        expect((await updateOperatingHours(bad, '22:00')).success).toBe(false);
      }
      expect(mocks.mockFrom).not.toHaveBeenCalled();
    });

    it('refuses open === close (ambiguous 24h window)', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      const result = await updateOperatingHours('10:00', '10:00');
      expect(result.success).toBe(false);
      expect(mocks.mockFrom).not.toHaveBeenCalled();
    });

    it('persists hours on restaurant_settings id=1 and revalidates checkout', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      const updateChain = makeUpdateChain([{ id: 1 }], null);
      mocks.mockFrom.mockReturnValueOnce(updateChain as unknown as ReturnType<typeof mocks.mockFrom>);
      const result = await updateOperatingHours('09:00', '22:00');
      expect(result.success).toBe(true);
      expect(mocks.mockFrom).toHaveBeenCalledWith('restaurant_settings');
      const payload = (updateChain.update as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(payload).toMatchObject({ open_time: '09:00', close_time: '22:00' });
      expect((updateChain.update as ReturnType<typeof vi.fn>).mock.calls[0][0].updated_at).toBeDefined();
      expect(updateChain.update).toHaveBeenCalled();
    });

    it('clearing hours to always-open passes nulls through', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      const updateChain = makeUpdateChain([{ id: 1 }], null);
      mocks.mockFrom.mockReturnValueOnce(updateChain as unknown as ReturnType<typeof mocks.mockFrom>);
      const result = await updateOperatingHours(null, null);
      expect(result.success).toBe(true);
      expect((updateChain.update as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatchObject({ open_time: null, close_time: null });
    });
  });
```

NOTE: `makeUpdateChain` already exists in this file (`ownerActions.test.ts:1570-1580`); reuses `mocks.mockVerifyAdminSession` (aliased `mockForge` naming may differ — use whatever the file defines for `verifyAdminSession`; in this file it is `mocks.mockVerifyAdminSession`). Add `updateOperatingHours` to the import at the top of the test file's `ownerActions` import.
Also add to `orderActions.quote.test.ts` a stub-row variant: copy the existing `app_settings` chain in `chainFor` (line 47) so `restaurant_settings` returns `{ open_time: '09:00', close_time: '22:00' }` excluding the fake now → assert `quoteOrder` returns exactly `'Restaurant is currently closed. Please check operating hours.'` and `svc.rpc` never called — proving the gate fires before any route/Google dependency (hours read happens via the `settingsRes` parallel read, gate at `orderActions.ts:246-249`).
- [ ] **Step 2: Run to verify FAIL** — `npx vitest run src/tests/unit/actions/ownerActions.test.ts` → `updateOperatingHours` not exported.
- [ ] **Step 3: Implement** after `updateAutoRejectMinutes` (ownerActions.ts:1644), mirroring that write pattern exactly:

```ts
const OPERATING_HOURS_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export async function updateOperatingHours(
  openTime: string | null,
  closeTime: string | null,
): Promise<{ success: boolean; error?: string }> {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  const hasOpen = openTime !== null;
  const hasClose = closeTime !== null;
  if (hasOpen !== hasClose) {
    return { success: false, error: 'Both opening and closing times are required together (or leave both blank).' };
  }
  if (openTime && closeTime) {
    if (!OPERATING_HOURS_RE.test(openTime) || !OPERATING_HOURS_RE.test(closeTime)) {
      return { success: false, error: 'Operating hours must use the 24-hour HH:MM format.' };
    }
    if (openTime === closeTime) {
      return { success: false, error: 'Opening and closing times cannot be identical.' };
    }
  }

  const { error } = await supabaseAdmin
    .from('restaurant_settings')
    .update({ open_time: openTime, close_time: closeTime, updated_at: new Date().toISOString() })
    .eq('id', 1);

  if (error) return { success: false, error: error.message };
  revalidatePath('/admin/settings');
  revalidatePath('/checkout');
  return { success: true };
}
```

- [ ] **Step 4: Verify** — `npx vitest run src/tests/unit/actions/ownerActions.test.ts src/tests/unit/actions/orderActions.quote.test.ts` → PASS.
- [ ] **Step 5: Commit** — `git add src/app/actions/ownerActions.ts src/tests/unit/actions/ownerActions.test.ts src/tests/unit/actions/orderActions.quote.test.ts && git commit -m "feat(trial-polish): admin-writable operating hours with strict HH:MM validation"`

---

### Task 7: Thread the DB config into the two SERVER fee call sites

**Files:**
- Modify: `src/app/actions/orderActions.ts:15,175-181(context :179),257-258,311`
- Modify: `src/app/actions/distanceActions.ts:251-266`

- [ ] **Step 1: orderActions.** (a) swap the import line 15: `import { calculateDeliveryFee } from '@/lib/pricing';` → `import { calculateDeliveryFee } from '@/lib/deliveryFee';` and add `import { deliveryFeeConfigFromRow } from '@/lib/deliveryFee';`. (b) widen the `app_settings` select at :179 to include the five fee columns: `.select('delivery_enabled, max_delivery_radius, delivery_fee_upto_2_km, delivery_fee_upto_3_km, delivery_fee_upto_5_km, delivery_fee_after_5_base, delivery_fee_after_5_per_km')`. (c) after the `appSettings` destructure at :258 add:

```ts
  const feeConfig = appSettings ? deliveryFeeConfigFromRow(appSettings) : undefined;
```

(d) change the fee call at :311 to:

```ts
  let deliveryFee = calculateDeliveryFee(distanceKm, feeConfig);
```

(no behavior change when columns are defaults — `feeConfig` numbers equal the module defaults).
- [ ] **Step 2: distanceActions `quoteDeliveryFee`.** Replace the dynamic imports at :250-251 and add the config read BEFORE the route fetch (so a broken Google route never burns quota on an unread config):

```ts
  const [{ getRestoCoordinatesFromDb }, { calculateDeliveryFee }, { getDeliveryFeeConfig }] = await Promise.all([
    import('@/lib/restoLocation'),
    import('@/lib/deliveryFee'),
    import('@/lib/deliveryFeeConfig'),
  ]);
  if (!isValidLatLng(lat, lng)) {
    return { success: false, error: 'Invalid coordinates provided' };
  }
  let origin: { lat: number; lng: number };
  try {
    origin = await getRestoCoordinatesFromDb();
  } catch (err) {
    logger.error('[quoteDeliveryFee] restaurant coordinates missing:', err);
    return { success: false, error: 'Restaurant location not configured' };
  }
  const feeConfig = await getDeliveryFeeConfig();
  const route = await getGoogleMapsRouteData(origin.lat, origin.lng, lat, lng);
  if (!route) {
    return { success: false, error: 'route_unavailable' };
  }
  return { success: true, data: { distanceKm: route.distanceKm, deliveryFee: calculateDeliveryFee(route.distanceKm, feeConfig) } };
```

- [ ] **Step 3: Keep existing unit tests green.** `src/tests/unit/actions/quoteDeliveryFee.test.ts` now hits a real `supabaseAdmin` read it never mocked before — add at its top:

```ts
vi.mock('@/lib/deliveryFeeConfig', () => ({
  getDeliveryFeeConfig: vi.fn(async () => ({
    upTo2Km: 30, upTo3Km: 35, upTo5Km: 45, after5Base: 15, after5PerKm: 7,
  })),
}));
```

All three existing tests stay green (fee 57, proximity 0.01 → 30, invalid coords).
- [ ] **Step 4: Add a custom-config evidence test** in `src/tests/unit/actions/orderActions.quote.test.ts` — mock `app_settings` select to a row carrying the five fee columns (40/50/60/20/9) and distance 4.0 → assert `result.data.delivery_fee` is `60` (NOT the scalar default 45), proving the DB row overrides the default slabs server-side:

```ts
    it('VC-1: a custom app_settings fee row overrides the default slabs', async () => {
      const row = {
        delivery_enabled: true, max_delivery_radius: 50,
        delivery_fee_upto_2_km: '40', delivery_fee_upto_3_km: '50', delivery_fee_upto_5_km: '60',
        delivery_fee_after_5_base: '20', delivery_fee_after_5_per_km: '9',
      };
      svc.from.mockImplementation((table: string) => {
        if (table === 'app_settings')
          return { select: () => ({ eq: () => ({ single: async () => ({ data: row, error: null }) }) }) };
        return chainFor(table);
      });
      dist.getGoogleMapsRouteData.mockResolvedValue({ distanceKm: 4, durationSeconds: 600 });
      const result = await quoteOrder(validInput);
      expect(result.success).toBe(true);
      if (result.success) expect(result.data.delivery_fee).toBe(60);
    });
```

- [ ] **Step 5: Verify** — `npx vitest run src/tests/unit/actions/quoteDeliveryFee.test.ts src/tests/unit/actions/orderActions.quote.test.ts src/tests/unit/actions/orderActions.test.ts` → PASS (orderActions.test.ts mocks `app_settings` single → `{data:null,error:null}` → `feeConfig=undefined` → defaults; `delivery_fee=35` unchanged).
- [ ] **Step 6: Commit** — `git add src/app/actions/orderActions.ts src/app/actions/distanceActions.ts src/tests/unit/actions/quoteDeliveryFee.test.ts src/tests/unit/actions/orderActions.quote.test.ts && git commit -m "feat(trial-polish): server fee paths read the DB-configured slabs"`

---

### Task 8: Checkout preview uses the server-provided config (server→client prop)

**Files:**
- Modify: `src/app/checkout/page.tsx` (9 lines), `src/app/checkout/CheckoutPageClient.tsx:1-20,55`, `src/components/CheckoutForm.tsx:89-97,221,335,343,461,549,557,659,696,1098`
- Modify (test fix): `src/tests/unit/components/CheckoutForm.tax.test.tsx` and `src/tests/unit/checkout/checkoutForm-preview-fee.test.tsx`

- [ ] **Step 1: Server page loads both in parallel** — replace `src/app/checkout/page.tsx` entirely:

```ts
import CheckoutPageClient from './CheckoutPageClient';
import { getRestoCoordinatesFromDb } from '@/lib/restoLocation';
import { getDeliveryFeeConfig } from '@/lib/deliveryFeeConfig';

export const dynamic = 'force-dynamic';

export default async function CheckoutPage() {
  const [restoCoords, feeConfig] = await Promise.all([
    getRestoCoordinatesFromDb().catch(() => null),
    getDeliveryFeeConfig().catch(() => null),
  ]);
  return <CheckoutPageClient restoCoords={restoCoords} feeConfig={feeConfig} />;
}
```

(`getDeliveryFeeConfig` never throws — the `.catch(() => null)` is defense for a widgetless deploy; client falls back to module defaults.)
- [ ] **Step 2: Thread the prop.** `CheckoutPageClient.tsx` — accept `feeConfig` in props `{ restoCoords, feeConfig }: { restoCoords: {lat:number;lng:number}|null; feeConfig: import('@/lib/deliveryFee').DeliveryFeeConfig | null }` and pass `<CheckoutForm restoCoords={restoCoords} feeConfig={feeConfig} />`. In `CheckoutForm.tsx`: add `feeConfig?: import('@/lib/deliveryFee').DeliveryFeeConfig | null;` to the props destructure/type at :89-97, and near :221 add:

```ts
  const feeCfg = feeConfig ?? DEFAULT_DELIVERY_FEE_CONFIG;
```

with `import { calculateDeliveryFee, DEFAULT_DELIVERY_FEE_CONFIG } from '@/lib/deliveryFee';` replacing the `@/lib/pricing` import at line 18. Then thread `feeCfg` as the second arg at exactly the seven call sites (`:335, :343, :461, :549-557, :659, :696`) and pass the calculator to `AddressPicker` at :1098 as `deliveryFeeCalculator={(km: number) => calculateDeliveryFee(km, feeCfg)}`. `AddressPicker` keeps its own `deliveryFeeCalculator` prop signature (function `(km:number)=>number`) — unchanged.
- [ ] **Step 3: Fix the tax test properly.** `src/tests/unit/components/CheckoutForm.tax.test.tsx` — DELETE the inert mutation line `(DELIVERY_FEE_SLABS as {UPTO_2KM:number}).UPTO_2KM = 20;` and instead render with the fee config the test math expects:

```tsx
const TAX_FEE_CONFIG = { upTo2Km: 20, upTo3Km: 35, upTo5Km: 45, after5Base: 15, after5PerKm: 7 };
```

and pass `feeConfig={TAX_FEE_CONFIG}` at EVERY `render(<CheckoutForm … />)` in that file (there are 2: VC-3 on + VC-3 off). The assertions (GST ₹23.95 at 5% on ₹520 cart+20 fee etc., GRAND TOTAL) hold as before because the 1.5 km test-coordinate distance now resolves through `feeCfg.upTo2Km=20`.
- [ ] **Step 4: Mirror in `checkoutForm-preview-fee.test.tsx`** if it renders `CheckoutForm` directly — same `feeConfig={TAX_FEE_CONFIG}`-style pass (only where preview asserts exact slab fees). Leave `CheckoutForm.journeys.test.tsx` untouched (its `@/lib/pricing` factory mock stops mattering; the component no longer imports pricing, so `vi.mock('@/lib/pricing')` becomes dead but harmless) — BUT update its mock to `vi.mock('@/lib/deliveryFee', () => ({ calculateDeliveryFee: (km:number)=>(km<=2?30:km<=3?35:km<=5?45:15+Math.ceil(km)*7), DEFAULT_DELIVERY_FEE_CONFIG: { upTo2Km: 30, upTo3Km: 35, upTo5Km: 45, after5Base: 15, after5PerKm: 7 } }))` so the module graph stays honest and fee assertions (₹57) still hold.
- [ ] **Step 5: Verify** — `npx vitest run src/tests/unit/components/CheckoutForm.tax.test.tsx src/tests/unit/components/CheckoutForm.journeys.test.tsx src/tests/unit/checkout/checkoutForm-preview-fee.test.tsx` → PASS.
- [ ] **Step 6: Commit** — `git add src/app/checkout src/components/CheckoutForm.tsx src/tests/unit/components/CheckoutForm.tax.test.tsx src/tests/unit/checkout/checkoutForm-preview-fee.test.tsx src/tests/unit/components/CheckoutForm.journeys.test.tsx && git commit -m "feat(trial-polish): checkout preview uses the server-provided fee config"`

---

### Task 9: Admin `DeliverySettingsForm` + settings `delivery` tab — TDD

**Files:**
- Create: `src/components/admin/DeliverySettingsForm.tsx`
- Create: `src/tests/unit/components/DeliverySettingsForm.test.tsx`
- Modify: `src/app/admin/settings/page.tsx:33-39,~48-121,~125-136`

- [ ] **Step 1: Write the failing component tests** (mirror `PayoutSettingsForm.test.tsx` mock style: vi.mock both actions + ToastProvider; render via `@testing-library/react`):

```tsx
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => ({
  getAppSettings: vi.fn(),
  getRestaurantSettings: vi.fn(),
  updateAppSettings: vi.fn(),
  updateOperatingHours: vi.fn(),
  push: vi.fn(),
}));

vi.mock('@/app/actions/settingsActions', () => ({ getAppSettings: mocks.getAppSettings, updateAppSettings: mocks.updateAppSettings }));
vi.mock('@/app/actions/ownerActions', () => ({ getRestaurantSettings: mocks.getRestaurantSettings, updateOperatingHours: mocks.updateOperatingHours }));
vi.mock('@/components/ui/ToastProvider', () => ({ useToast: () => ({ push: mocks.push }) }));

import DeliverySettingsForm from '@/components/admin/DeliverySettingsForm';

describe('DeliverySettingsForm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAppSettings.mockResolvedValue({
      success: true,
      data: { delivery_fee_upto_2_km: 30, delivery_fee_upto_3_km: 35, delivery_fee_upto_5_km: 45, delivery_fee_after_5_base: 15, delivery_fee_after_5_per_km: 7 },
    });
    mocks.getRestaurantSettings.mockResolvedValue({
      success: true,
      data: { open_time: '09:00:00', close_time: '22:00:00' },
    });
  });

  it('loads current fees and normalizes HH:MM:SS → HH:MM into the inputs', async () => {
    render(<DeliverySettingsForm />);
    await waitFor(() => expect(screen.getByLabelText('Opens at')).toHaveValue('09:00'));
    expect(screen.getByLabelText('Closes at')).toHaveValue('22:00');
    expect(screen.getByLabelText('Delivery fee up to 3 km')).toHaveValue(35);
  });

  it('shows the inline non-monotonic error without calling the server', async () => {
    const user = userEvent.setup();
    render(<DeliverySettingsForm />);
    await waitFor(() => expect(screen.getByLabelText('Delivery fee up to 2 km')).toHaveValue(30));
    await user.clear(screen.getByLabelText('Delivery fee up to 2 km'));
    await user.type(screen.getByLabelText('Delivery fee up to 2 km'), '90');
    await user.click(screen.getByRole('button', { name: /save delivery settings/i }));
    await waitFor(() => expect(screen.getByText(/non-decreasing|increas/i)).toBeVisible());
    expect(mocks.updateAppSettings).not.toHaveBeenCalled();
    expect(mocks.updateOperatingHours).not.toHaveBeenCalled();
  });

  it('saves fees then hours and toasts both', async () => {
    mocks.updateAppSettings.mockResolvedValue({ success: true });
    mocks.updateOperatingHours.mockResolvedValue({ success: true });
    const user = userEvent.setup();
    render(<DeliverySettingsForm />);
    await waitFor(() => expect(screen.getByLabelText('Opens at')).toHaveValue('09:00'));
    await user.click(screen.getByRole('button', { name: /save delivery settings/i }));
    await waitFor(() => expect(mocks.updateAppSettings).toHaveBeenCalledWith({
      delivery_fee_upto_2_km: 30, delivery_fee_upto_3_km: 35, delivery_fee_upto_5_km: 45,
      delivery_fee_after_5_base: 15, delivery_fee_after_5_per_km: 7,
    }));
    expect(mocks.updateOperatingHours).toHaveBeenCalledWith('09:00', '22:00');
    expect(mocks.push).toHaveBeenCalledWith(expect.stringMatching(/saved/i), 'success');
  });
});
```

- [ ] **Step 2: Run to verify FAIL** — component does not exist.
- [ ] **Step 3: Implement `DeliverySettingsForm.tsx`** (clone of PayoutSettingsForm's load/validate/save skeleton, `timeToHHMM = (t: string|null) => t ? t.slice(0,5) : ''`):

```tsx
'use client';

import { useEffect, useState } from 'react';
import { getAppSettings, updateAppSettings } from '@/app/actions/settingsActions';
import { getRestaurantSettings, updateOperatingHours } from '@/app/actions/ownerActions';
import { DEFAULT_DELIVERY_FEE_CONFIG, validateDeliveryFeeConfig, type DeliveryFeeConfig } from '@/lib/deliveryFee';
import { useToast } from '@/components/ui/ToastProvider';

export default function DeliverySettingsForm() {
  const { push } = useToast();
  const [config, setConfig] = useState<DeliveryFeeConfig>(DEFAULT_DELIVERY_FEE_CONFIG);
  const [openAt, setOpenAt] = useState('');
  const [closeAt, setCloseAt] = useState('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    Promise.all([getAppSettings(), getRestaurantSettings()])
      .then(([appRes, restoRes]) => {
        if (cancelled) return;
        if (appRes.success && appRes.data) {
          const d = appRes.data as Record<string, unknown>;
          setConfig({
            upTo2Km: Number(d.delivery_fee_upto_2_km ?? DEFAULT_DELIVERY_FEE_CONFIG.upTo2Km),
            upTo3Km: Number(d.delivery_fee_upto_3_km ?? DEFAULT_DELIVERY_FEE_CONFIG.upTo3Km),
            upTo5Km: Number(d.delivery_fee_upto_5_km ?? DEFAULT_DELIVERY_FEE_CONFIG.upTo5Km),
            after5Base: Number(d.delivery_fee_after_5_base ?? DEFAULT_DELIVERY_FEE_CONFIG.after5Base),
            after5PerKm: Number(d.delivery_fee_after_5_per_km ?? DEFAULT_DELIVERY_FEE_CONFIG.after5PerKm),
          });
        }
        if (restoRes.success && restoRes.data) {
          const r = restoRes.data as { open_time?: string | null; close_time?: string | null };
          setOpenAt(r.open_time ? r.open_time.slice(0, 5) : '');
          setCloseAt(r.close_time ? r.close_time.slice(0, 5) : '');
        }
        setLoading(false);
      })
      .catch(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const setField = (key: keyof DeliveryFeeConfig) => (event: React.ChangeEvent<HTMLInputElement>) => {
    const raw = event.target.value;
    setConfig((prev) => ({ ...prev, [key]: raw === '' ? NaN : Number(raw) }));
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    const validation = validateDeliveryFeeConfig(config);
    if (validation) { setError(validation); return; }
    const openNorm = openAt.trim();
    const closeNorm = closeAt.trim();
    if ((openNorm && !/^([01]\d|2[0-3]):([0-5]\d)$/.test(openNorm)) || (closeNorm && !/^([01]\d|2[0-3]):([0-5]\d)$/.test(closeNorm))) {
      setError('Operating hours must use the 24-hour HH:MM format.');
      return;
    }
    if (openNorm !== closeNorm && (!openNorm || !closeNorm)) {
      setError('Both opening and closing times are required together (or leave both blank).');
      return;
    }
    if (openNorm && openNorm === closeNorm) {
      setError('Opening and closing times cannot be identical.');
      return;
    }
    setSubmitting(true);
    try {
      const feeRes = await updateAppSettings({
        delivery_fee_upto_2_km: config.upTo2Km,
        delivery_fee_upto_3_km: config.upTo3Km,
        delivery_fee_upto_5_km: config.upTo5Km,
        delivery_fee_after_5_base: config.after5Base,
        delivery_fee_after_5_per_km: config.after5PerKm,
      });
      if (!feeRes.success) { setError(feeRes.error ?? 'Failed to save delivery fees'); return; }
      const hoursRes = await updateOperatingHours(openNorm || null, closeNorm || null);
      if (!hoursRes.success) { setError(hoursRes.error ?? 'Failed to save operating hours'); return; }
      push('Delivery settings saved.', 'success');
    } catch {
      setError('Failed to save delivery settings');
    } finally {
      setSubmitting(false);
    }
  };

  const feeInput = (key: keyof DeliveryFeeConfig, label: string, min = 0, max = 10000) => (
    <label className="block text-xs font-bold uppercase text-slate-500">
      {label}
      <input
        aria-label={label}
        type="number"
        min={min}
        max={max}
        step={1}
        value={Number.isNaN(config[key]) ? '' : config[key]}
        onChange={setField(key)}
        disabled={loading || submitting}
        className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
      />
    </label>
  );

  return (
    <form onSubmit={handleSubmit} className="max-w-xl space-y-4 bg-white p-6 rounded-2xl border border-slate-200">
      <div>
        <h2 className="font-heading text-xl font-bold tracking-tight text-slate-900">Delivery &amp; fees</h2>
        <p className="mt-1 text-sm text-slate-500">Customer delivery fee slabs and the hours checkout is open. Charges apply on the next order.</p>
      </div>

      {error && (
        <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-100 p-3 rounded-xl">
          {error}
        </p>
      )}

      {feeInput('upTo2Km', 'Delivery fee up to 2 km')}
      {feeInput('upTo3Km', 'Delivery fee up to 3 km')}
      {feeInput('upTo5Km', 'Delivery fee up to 5 km')}
      {feeInput('after5Base', 'After-5 km base fee')}
      {feeInput('after5PerKm', 'After-5 km per km')}

      <div className="grid grid-cols-2 gap-4">
        <label className="block text-xs font-bold uppercase text-slate-500">
          Opens at
          <input aria-label="Opens at" type="time" value={openAt} onChange={(e) => setOpenAt(e.target.value)} disabled={loading || submitting} className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900" />
        </label>
        <label className="block text-xs font-bold uppercase text-slate-500">
          Closes at
          <input aria-label="Closes at" type="time" value={closeAt} onChange={(e) => setCloseAt(e.target.value)} disabled={loading || submitting} className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900" />
        </label>
      </div>
      <p className="text-xs text-slate-400">Leave both time fields blank for always-open.</p>

      <button
        type="submit"
        disabled={loading || submitting}
        className="inline-flex items-center justify-center rounded-xl bg-primary px-5 py-2.5 text-sm font-bold text-white shadow-lg shadow-primary/20 disabled:opacity-50"
      >
        {submitting ? 'Saving…' : 'Save delivery settings'}
      </button>
    </form>
  );
}
```

- [ ] **Step 4: Register the tab.** In `src/app/admin/settings/page.tsx`: extend the literal at :33 to `['info', 'orders', 'payments', 'password', 'printer', 'payout', 'delivery']` and the union to add `| 'delivery'`; add `import DeliverySettingsForm from '@/components/admin/DeliverySettingsForm';` and `Truck` to the `lucide-react` import; add a nav Link after the payout one (copy the pattern, label `Delivery & fees`, icon `<Truck size={16} />`); and add to the mount block: `{activeTab === 'delivery' && <DeliverySettingsForm />}`.
- [ ] **Step 5: Verify** — `npx vitest run src/tests/unit/components/DeliverySettingsForm.test.tsx` → PASS (3 tests); `npm run lint` clean.
- [ ] **Step 6: Acceptance e2e (full-suite only, registers evidence for VC-1/VC-5).** Create `src/tests/e2e/acceptance-settings-delivery.spec.ts` — seed via SQL from the service client (copy the service-client import scaffold and the `mintAdminToken()` cookie helper from `src/tests/e2e/order-lifecycle-hardening.spec.ts` into the new file): set fee columns to 40/50/60/20/9 via `supabase.from('app_settings').update({...}).eq('id','global')`; login admin (cookie from `mintAdminToken()` helper in the same file); goto `/admin/settings?tab=delivery`; `await expect(page.getByRole('button', { name: /save delivery settings/i })).toBeVisible()`; assert inputs `getByLabel('Delivery fee up to 3 km')` have value 50; type a non-monotonic cadence (2 km = 90), click save → `expect(page.getByRole('alert')).toContainText(/monotonic|non-decreasing|Fee slabs/i)`; restore correct values + save → toast `Delivery settings saved.`; assert DB via `supabase.from('app_settings').select(...).eq('id','global').single()` matches; finish with an `UPDATE` to restore defaults 30/35/45/15/7. Commit includes this spec: `git commit -m "e2e(trial-polish): delivery settings persistence acceptance"` (same commit).
- [ ] **Step 7: Commit** — `git add src/components/admin/DeliverySettingsForm.tsx src/tests/unit/components/DeliverySettingsForm.test.tsx src/app/admin/settings/page.tsx src/tests/e2e/acceptance-settings-delivery.spec.ts && git commit -m "feat(trial-polish): admin Delivery & fees settings tab"`

---

### Task 10: Workstream C — migration `owner_delivery_override.sql` + registration + types

**Files:**
- Create: `supabase/migrations/20261031000001_owner_delivery_override.sql`
- Modify: `scripts/apply_migrations.mjs` (append after the Task-1 entry), `src/types/database.types.ts` (orders Row, anchor :773-776)

- [ ] **Step 1: Write the migration**:

```sql
-- Workstream C (P-8): audited owner delivery override. Only effective when the
-- standard rider path is impossible (rider at door, GPS stale). The earning is
-- settled by the SAME deliver_order RPC the rider path uses, so credits move
-- exactly once; these columns are the audit stamp, never the money.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS delivery_override_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS delivery_override_reason TEXT,
  ADD COLUMN IF NOT EXISTS delivery_override_by TEXT;

COMMENT ON COLUMN public.orders.delivery_override_at IS 'Set when the owner (not the rider app) settled this delivery via the override path';
COMMENT ON COLUMN public.orders.delivery_override_reason IS 'Free-text justification, min 3 chars, captured in the override prompt';
COMMENT ON COLUMN public.orders.delivery_override_by IS 'Admin session marker at override time';
```

- [ ] **Step 2: Register** in `scripts/apply_migrations.mjs` right after the Task-1 line:

```js
  'supabase/migrations/20261031000001_owner_delivery_override.sql',
```

- [ ] **Step 3: Hand-append types.** In `src/types/database.types.ts` `orders` Row (anchor: the two lines at :773-776 around `awaiting_pickup_otp_at` / `pickup_otp_verified_at`) add:

```ts
delivery_override_at: string | null
delivery_override_reason: string | null
delivery_override_by: string | null
```

and the corresponding `Update` entries `delivery_override_at?: string | null` etc. (Insert: same `?:` nullable shape).
- [ ] **Step 4: Verify** — `npm run lint`.
- [ ] **Step 5: Commit** — `git add supabase/migrations/20261031000001_owner_delivery_override.sql scripts/apply_migrations.mjs src/types/database.types.ts && git commit -m "feat(trial-polish): audited owner delivery override columns"`

---

### Task 11: `ownerConfirmDelivery(orderId, reason)` — TDD (P-8 server core)

**Files:**
- Modify: `src/app/actions/ownerActions.ts` (new export directly after `markDeliveredByOwner` at :428)
- Test: `src/tests/unit/actions/ownerActions.test.ts` (new describe next to the `markDeliveredByOwner` block, :1565-1674)

- [ ] **Step 1: Write the failing tests** (reuse `makeFetchChain`/`makeUpdateChain` from :1568-1581; `ORDER_ID`, `mocks.mockVerifyAdminSession`, `mocks.mockRpc` already exist in this file's scope). Local helper in the new describe:

```ts
    function overrideFetch(order: unknown, err: unknown = null) {
      const single = vi.fn().mockResolvedValue({ data: order, error: err });
      const eqChain: Record<string, unknown> = { single };
      return { select: vi.fn().mockReturnValue({ eq: eqChain }) };
    }
```

```ts
  describe('ownerConfirmDelivery (P-8)', () => {
    const RIDER_ID = '11111111-1111-1111-1111-111111111111';
    const baseOrder = {
      id: ORDER_ID, order_status: 'out_for_delivery', rider_id: RIDER_ID,
      rider_earning: 0, distance_km: 4, pickup_otp_verified_at: '2026-10-31T10:00:00.000Z',
      delivery_override_at: null, payment_method: 'cod',
      batch_id: null, batch_index: null, lat: 24.79, lng: 85.01,
    };

    it('requires an admin session', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      const result = await ownerConfirmDelivery(ORDER_ID, 'rider stuck at door');
      expect(result.success).toBe(false);
      expect(mocks.mockFrom).not.toHaveBeenCalled();
    });

    it('requires a reason of at least 3 chars', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      for (const bad of ['', 'no', 'x'.repeat(501)]) {
        const result = await ownerConfirmDelivery(ORDER_ID, bad);
        expect(result.success).toBe(false);
        expect(result.error).toMatch(/reason/i);
      }
      expect(mocks.mockFrom).not.toHaveBeenCalled();
    });

    it('refuses non-out_for_delivery orders', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      mocks.mockFrom.mockReturnValueOnce(overrideFetch({ ...baseOrder, order_status: 'preparing' }));
      const result = await ownerConfirmDelivery(ORDER_ID, 'rider stuck at door');
      expect(result.success).toBe(false);
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('refuses an order without a rider (use the standard Delivered button)', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      mocks.mockFrom.mockReturnValueOnce(overrideFetch({ ...baseOrder, rider_id: null }));
      const result = await ownerConfirmDelivery(ORDER_ID, 'rider stuck at door');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Order has no rider — use the standard delivered button');
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('refuses unverified pickup proof — the rider may not be at the door', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      mocks.mockFrom.mockReturnValueOnce(overrideFetch({ ...baseOrder, pickup_otp_verified_at: null }));
      const result = await ownerConfirmDelivery(ORDER_ID, 'rider stuck at door');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Delivery proof missing: pickup code was not verified — override refused');
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('settles through deliver_order using the ORDER rider id and stamps the audit triple', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      mocks.mockFrom.mockReturnValueOnce(overrideFetch(baseOrder));
      mocks.mockRpc.mockResolvedValueOnce({ error: null });
      const stampChain = makeUpdateChain([{ id: ORDER_ID }], null);
      mocks.mockFrom.mockReturnValueOnce(stampChain as unknown as ReturnType<typeof mocks.mockFrom>);

      const result = await ownerConfirmDelivery(ORDER_ID, 'rider stuck at door, GPS stale');
      expect(result.success).toBe(true);
      expect(mocks.mockRpc).toHaveBeenCalledWith('deliver_order', {
        p_order_id: ORDER_ID, p_rider_id: RIDER_ID, p_rider_earning: 60, // 4 km → calculateRiderPayout(4, payout cfg)
      });
      const stamp = (stampChain.update as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(stamp.delivery_override_reason).toBe('rider stuck at door, GPS stale');
      expect(stamp.delivery_override_at).toBeDefined();
      expect(stamp.delivery_override_by).toBe('owner');
    });

    it('is idempotent on retry: delivered + already stamped → success, ZERO writes', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      mocks.mockFrom.mockReturnValueOnce(overrideFetch({
        ...baseOrder, order_status: 'delivered', rider_earning: 60,
        delivery_override_at: '2026-10-31T10:05:00.000Z',
        delivery_override_reason: 'first run', delivery_override_by: 'owner',
      }));
      const result = await ownerConfirmDelivery(ORDER_ID, 'second tap');
      expect(result.success).toBe(true);
      expect(mocks.mockRpc).not.toHaveBeenCalled();
      expect(mocks.mockFrom).toHaveBeenCalledTimes(1);
    });

    it('delivered but unstamped (crash between RPC and stamp) → stamps ONLY, no second credit', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      mocks.mockFrom.mockReturnValueOnce(overrideFetch({ ...baseOrder, order_status: 'delivered', rider_earning: 60 }));
      const stampChain = makeUpdateChain([{ id: ORDER_ID }], null);
      mocks.mockFrom.mockReturnValueOnce(stampChain as unknown as ReturnType<typeof mocks.mockFrom>);
      const result = await ownerConfirmDelivery(ORDER_ID, 'retry after crash');
      expect(result.success).toBe(true);
      expect(mocks.mockRpc).not.toHaveBeenCalled();
      expect((stampChain.update as ReturnType<typeof vi.fn>).mock.calls[0][0].delivery_override_reason).toBe('retry after crash');
    });

    it('batch stop-2 cannot override before stop 1 is delivered', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      mocks.mockFrom.mockReturnValueOnce(overrideFetch({ ...baseOrder, batch_id: 'b1', batch_index: 2 }));
      mocks.mockFrom.mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ single: async () => ({ data: { order_status: 'awaiting_pickup_otp' }, error: null }) }) }) }) as unknown as ReturnType<typeof mocks.mockFrom> });
      const result = await ownerConfirmDelivery(ORDER_ID, 'rider stuck at door');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Batch: deliver stop 1 first');
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('no distance → no payable earning → actionable refusal, no credit', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
      mocks.mockFrom.mockReturnValueOnce(overrideFetch({ ...baseOrder, distance_km: null, rider_earning: 0 }));
      const result = await ownerConfirmDelivery(ORDER_ID, 'rider stuck at door');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Delivery pay unavailable — ask the owner to re-dispatch this order');
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });
  });
```

- [ ] **Step 2: Run to verify FAIL** — `npx vitest run src/tests/unit/actions/ownerActions.test.ts`.
- [ ] **Step 3: Implement** after `markDeliveredByOwner` (:428). Imports needed already exist in ownerActions.ts: `calculateRiderPayout`, `getRiderPayoutConfig` (:32-33).

```ts
export async function ownerConfirmDelivery(orderId: string, reason: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  if (!isValidUUID(orderId)) {
    return { success: false, error: 'Invalid order ID' };
  }
  const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
  if (trimmedReason.length < 3 || trimmedReason.length > 500) {
    return { success: false, error: 'Give a short reason (3–500 characters) for the audit trail.' };
  }

  const { data: order, error: fetchError } = await supabaseAdmin
    .from('orders')
    .select('id, order_status, rider_id, rider_earning, distance_km, pickup_otp_verified_at, delivery_override_at, delivery_override_reason, delivery_override_by, batch_id, batch_index, lat, lng, payment_method')
    .eq('id', orderId)
    .single();

  if (fetchError || !order) return { success: false, error: 'Order not found' };
  if (order.order_status === 'delivered') {
    if (order.delivery_override_at) return { success: true };
    // Settled in an earlier attempt but the audit stamp write failed/crashed.
    const { error: stampError } = await supabaseAdmin
      .from('orders')
      .update({
        delivery_override_at: new Date().toISOString(),
        delivery_override_reason: trimmedReason,
        delivery_override_by: 'owner',
      })
      .eq('id', orderId)
      .is('delivery_override_at', null)
      .select();
    if (stampError) {
      return { success: false, error: 'Delivery succeeded, but the override audit stamp failed — retry once to record it.' };
    }
    revalidatePath('/admin/orders');
    return { success: true };
  }
  if (order.order_status !== 'out_for_delivery') {
    return { success: false, error: 'Only out-for-delivery orders can be overridden' };
  }
  if (order.rider_id === null) {
    return { success: false, error: 'Order has no rider — use the standard delivered button' };
  }
  if (!order.pickup_otp_verified_at) {
    return { success: false, error: 'Delivery proof missing: pickup code was not verified — override refused' };
  }

  if (order.batch_id && order.batch_index === 2) {
    const { data: firstStop } = await supabaseAdmin
      .from('orders')
      .select('order_status')
      .eq('batch_id', order.batch_id)
      .eq('batch_index', 1)
      .single();
    if (!firstStop || firstStop.order_status !== 'delivered') {
      return { success: false, error: 'Batch: deliver stop 1 first' };
    }
  }

  const payoutConfig = await getRiderPayoutConfig();
  const storedEarning = Number(order.rider_earning ?? 0);
  const deliveryEarning = storedEarning > 0
    ? storedEarning
    : (order.distance_km != null ? calculateRiderPayout(order.distance_km, payoutConfig) : null);
  if (deliveryEarning == null) {
    return { success: false, error: 'Delivery pay unavailable — ask the owner to re-dispatch this order' };
  }

  // Same settlement RPC as the rider path — credits move exactly once.
  const { error: deliverError } = await supabaseAdmin.rpc('deliver_order', {
    p_order_id: orderId,
    p_rider_id: order.rider_id,
    p_rider_earning: deliveryEarning,
  });

  if (deliverError) {
    const isStateRefusal = deliverError.message === 'Order not found or delivery proof missing';
    return {
      success: false,
      error: isStateRefusal
        ? 'Delivery not recorded — order state or delivery proof changed. Refresh and try again.'
        : deliverError.message,
    };
  }

  const { error: stampErr } = await supabaseAdmin
    .from('orders')
    .update({
      delivery_override_at: new Date().toISOString(),
      delivery_override_reason: trimmedReason,
      delivery_override_by: 'owner',
    })
    .eq('id', orderId)
    .is('delivery_override_at', null)
    .select();

  revalidatePath('/admin/orders');
  revalidatePath('/admin/reports');
  revalidatePath(`/track/order/${orderId}`);
  if (stampErr) {
    return { success: false, error: 'Delivery succeeded, but the override audit stamp failed — retry once to record it (no double credit).' };
  }
  return { success: true };
}
```

NOTE on `p_rider_earning: 60` in the settle test: with the default payout config `upTo3_5Km:40, perKmRate:12` → `calculateRiderPayout(4)` = `Math.ceil(12*4 - 1e-9)` = 48? NO — mirror exactly the rider path's rule; if the test DB config differs, assert with the SAME expression instead of a literal: `p_rider_earning: calculateRiderPayout(4, DEFAULT_RIDER_PAYOUT)` (import it in the test). Prefer this over literals to stay config-agnostic.
- [ ] **Step 4: Verify Tier-1** — `npm run lint && npx vitest run src/tests/unit/actions/ownerActions.test.ts` → PASS (existing 40+ tests unchanged).
- [ ] **Step 5: Commit** — `git add src/app/actions/ownerActions.ts src/tests/unit/actions/ownerActions.test.ts && git commit -m "feat(trial-polish): audited owner delivery override settles through deliver_order (P-8)"`

---

### Task 12: Override UI — OrderCard amber "Override" + OwnerDashboardClient handler

**Files:**
- Modify: `src/components/owner/OrderCard.tsx:17-41,161-170,~428-453`
- Modify: `src/components/owner/OwnerDashboardClient.tsx:7,~259,348-378 neighborhood,512-527`

- [ ] **Step 1: OrderCard props + badge + button.** Add `onConfirmDeliveryOverride?: (orderId: string) => void;` to `OrderCardProps` (:17-41). After the status badge span at :161, render the override badge when stamped:

```tsx
        <span className="px-3 py-1 rounded-full text-[9px] font-semibold uppercase tracking-wide border bg-amber-50 text-amber-700 border-amber-200">
          Owner override
        </span>
```

wrapped in `{order.delivery_override_reason ? <span>…</span> : null}` (typographic truncation: `<span title={order.delivery_override_reason}>Owner override · {order.delivery_override_reason}</span>` ≤ 60 chars via `reason.length > 60 ? reason.slice(0,57)+'…' : reason`). In the `out_for_delivery` block (:428-453), insert BEFORE the green `Delivered` button:

```tsx
              {onConfirmDeliveryOverride && !!order.rider_id && (
                <button
                  onClick={() => onConfirmDeliveryOverride?.(order.id)}
                  disabled={updating}
                  title="Rider at door but proof/GPS failed — credit the rider and record delivery"
                  className="flex-1 flex items-center justify-center gap-2 px-6 py-2.5 bg-amber-500 hover:bg-amber-600 text-white rounded-xl text-[10px] font-semibold uppercase tracking-wide btn-press disabled:opacity-40"
                >
                  <AlertTriangle size={14} /> Override
                </button>
              )}
```

(`AlertTriangle` from `lucide-react` — add to that file's icon import; `dispatchErrors` already renders inside the card at :282-286, so server refusals surface automatically.)
- [ ] **Step 2: OwnerDashboardClient handler + wiring.** Add `ownerConfirmDelivery` to the actions import at line 7. Add below `handleMarkDelivered` (:233-259), following the `window.confirm` pattern of `handleBookRapido` (:348-378):

```ts
  const handleConfirmDeliveryOverride = useCallback(async (orderId: string) => {
    const reason = window.prompt('Delivery override — why is the rider path not possible?\n(e.g. "rider stuck at door, GPS stale")');
    if (reason === null) return;
    if (reason.trim().length < 3) {
      push('Give a short reason (3–500 characters) for the audit trail.', 'error');
      return;
    }
    pendingOrderIdsRef.current.add(orderId);
    setUpdating(orderId);
    setDispatchErrors((prev) => {
      if (!prev.has(orderId)) return prev;
      const next = new Map(prev);
      next.delete(orderId);
      return next;
    });
    try {
      const result = await ownerConfirmDelivery(orderId, reason);
      if (!result.success) {
        setDispatchErrors((prev) => new Map(prev).set(orderId, `Override failed: ${result.error}`));
      } else {
        const nowIso = new Date().toISOString();
        setOrders((prev) =>
          prev.map((o) =>
            o.id === orderId
              ? ({
                  ...o,
                  order_status: 'delivered',
                  rider_earning: o.rider_earning && o.rider_earning > 0 ? o.rider_earning : null,
                  delivery_override_at: nowIso,
                  delivery_override_reason: reason.trim(),
                  delivery_override_by: 'owner',
                } as OrderRecord)
              : o
          )
        );
      }
    } finally {
      pendingOrderIdsRef.current.delete(orderId);
      setUpdating(null);
    }
  }, [push]);
```

Then pass `onConfirmDeliveryOverride={handleConfirmDeliveryOverride}` at BOTH `OrderCard` call sites (`:465-493` kitchen section and `:512-527` dispatched section) — exactly like `onMarkDelivered`.
- [ ] **Step 3: Type-only component test.** Add to the existing OrderCard test file (`src/tests/unit/components/OrderCard.test.tsx` — locate via glob; it exists covering OrderCard rendering): a case asserting the Override button renders ONLY for `out_for_delivery` + `rider_id` set + handler passed, and clicking calls it with the order id; and that a `delivery_override_reason` renders the "Owner override" badge. Use the same makeOrder fixture helpers the file already defines.
- [ ] **Step 4: Verify** — `npm run lint && npx vitest run src/tests/unit/components/OrderCard.test.tsx src/tests/unit/components/OwnerDashboard.test.tsx` (second file optional if absent).
- [ ] **Step 5: Commit** — `git add src/components/owner/OrderCard.tsx src/components/owner/OwnerDashboardClient.tsx src/tests/unit/components/OrderCard.test.tsx && git commit -m "feat(trial-polish): owner override button with reason prompt and audit badge"`

---

### Task 13: Rider deliver tap fetches fresh GPS best-effort (server stays fail-closed)

**Files:**
- Modify: `src/app/rider/dashboard/page.tsx:405-422`

- [ ] **Step 1: Implement.** Replace `handleDelivered` with:

```ts
  const handleDelivered = async (orderId: string): Promise<{ success: boolean; error?: string }> => {
    if (!rider) return { success: false, error: 'No active session' };
    setActionLoading(true);
    try {
      // Best-effort fresh fix so the server's 0.2 km gate judges the CURRENT
      // position, not the last background write. Server stays fail-closed.
      try {
        await getCurrentPosition();
      } catch (gpsErr) {
        logger.warn('[RiderDashboard] Deliver-tap GPS refresh failed; using last known fix:', gpsErr);
      }
      const result = await markOrderAsDeliveredRider(rider.token, orderId, rider.id);
      if (result.success) {
        try { await refreshData(); } catch (e) {
          logger.error('[RiderDashboard] refreshData after delivery failed (delivery succeeded):', e);
        }
      }
      return result;
    } catch (err) {
      logger.error('[RiderDashboard] handleDelivered error:', err);
      return { success: false, error: 'A network error occurred. Please try again.' };
    } finally {
      setActionLoading(false);
    }
  };
```

- [ ] **Step 2: Verify** — existing rider page tests (if any) + `npm run lint && npx vitest run src/tests/unit/actions/riderActions.test.ts src/tests/unit/security/vc-5.2-delivery-proof.test.ts` → PASS (no server change).
- [ ] **Step 3: Commit** — `git add src/app/rider/dashboard/page.tsx && git commit -m "feat(trial-polish): deliver tap refreshes GPS best-effort before settlement"`

---

### Task 14: Workstream D (server) — shared verify core + `verifyPickupOtpByOwner` + `getRiderPickupOtp` — TDD

**Files:**
- Modify: `src/app/actions/riderActions.server.ts:18-24,623-740` (+ append the two new exports near `verifyPickupOtp`)
- Create: `src/tests/unit/actions/pickupOtpFlip.test.ts`

- [ ] **Step 1: Extend the crypto import block** (:18-24) with `decryptPickupOtp`:

```ts
import {
  generateOtpCode, otpExpiresAt, isLockedOut, isOtpExpired, lockoutUntil,
  otpMatches, isHashedPickupOtp, hashPickupOtp, pickupOtpMatches, encryptPickupOtp,
  decryptPickupOtp, PICKUP_OTP_MAX_ATTEMPTS,
} from '@/lib/pickupOtp';
```

- [ ] **Step 2: Extract the shared core.** Cut the body of `verifyPickupOtp` (:623-740, everything after the rate-limit/verifyRiderExists gates) into a private function, and make BOTH flows call it. New shape in `riderActions.server.ts`:

```ts
interface VerifyCoreOpts {
  requireOwnership: boolean;
  setRiderStartedAt: boolean;
}

async function verifyPickupCodeForOrder(
  orderId: string,
  code: string,
  riderId: string,
  opts: VerifyCoreOpts,
) {
  try {
    const { data: order } = await supabaseAdmin
      .from('orders')
      .select('rider_id, order_status, batch_id')
      .eq('id', orderId)
      .single();

    const effectiveRiderId = opts.requireOwnership ? riderId : (order?.rider_id ?? '');
    if (opts.requireOwnership && order?.rider_id !== riderId) return { success: false, error: 'Not your order' };
    if (!opts.requireOwnership && order?.rider_id == null) {
      return { success: false, error: 'Order has no rider assigned' };
    }
    if (order?.order_status === 'out_for_delivery') return { success: true };
    if (order?.order_status !== 'awaiting_pickup_otp') {
      return { success: false, error: 'Order is not awaiting a pickup code' };
    }

    const { data: otp } = await supabaseAdmin
      .from('order_pickup_otps')
      .select('otp_code, attempts, expires_at, locked_until')
      .eq('order_id', orderId)
      .single();
    if (!otp) return { success: false, error: 'No pickup code issued. Tap Arrived again.' };

    const nowMs = Date.now();
    if (isLockedOut(otp.locked_until, nowMs)) {
      return { success: false, error: 'Too many wrong codes. Try again shortly.', remainingAttempts: 0 };
    }

    if (isOtpExpired(otp.expires_at, nowMs)) {
      const refreshedCode = generateOtpCode();
      await supabaseAdmin.from('order_pickup_otps').upsert({
        order_id: orderId,
        otp_code: hashPickupOtp(refreshedCode, orderId),
        otp_code_enc: encryptPickupOtp(refreshedCode),
        attempts: 0,
        expires_at: otpExpiresAt(nowMs),
        locked_until: null,
        updated_at: new Date(nowMs).toISOString(),
      }, { onConflict: 'order_id' });
      return { success: false, error: 'Code expired and was refreshed. Ask the restaurant for the new code.' };
    }

    const storedOtp = otp.otp_code as string;
    const codeOk = isHashedPickupOtp(storedOtp)
      ? pickupOtpMatches(code, storedOtp, orderId)
      : otpMatches(code, storedOtp);
    if (!codeOk) {
      const attempts = (otp.attempts ?? 0) + 1;
      const maxed = attempts >= PICKUP_OTP_MAX_ATTEMPTS;
      await supabaseAdmin.from('order_pickup_otps').update({
        attempts,
        locked_until: maxed ? lockoutUntil(nowMs) : null,
        updated_at: new Date(nowMs).toISOString(),
      }).eq('order_id', orderId);
      return {
        success: false,
        error: maxed ? 'Too many wrong codes. Handover locked for a few minutes.' : 'Incorrect code',
        remainingAttempts: Math.max(0, PICKUP_OTP_MAX_ATTEMPTS - attempts),
      };
    }

    let stopIds: string[] = [orderId];
    if (order.batch_id) {
      const { data: siblings } = await supabaseAdmin.from('orders').select('id').eq('batch_id', order.batch_id);
      stopIds = (siblings ?? [{ id: orderId }]).map((r) => r.id);
    }

    const startedPayload: Record<string, unknown> = {
      order_status: 'out_for_delivery',
      pickup_otp_verified_at: new Date(nowMs).toISOString(),
    };
    if (opts.setRiderStartedAt) startedPayload.rider_started_at = new Date(nowMs).toISOString();

    const { data: started, error } = await supabaseAdmin
      .from('orders')
      .update(startedPayload)
      .eq('rider_id', effectiveRiderId)
      .in('id', stopIds)
      .eq('order_status', 'awaiting_pickup_otp')
      .select('id');

    if (error) return { success: false, error: error.message };
    if (!started || started.length === 0) {
      return { success: false, error: 'Order no longer awaiting pickup (state diverged)' };
    }

    await supabaseAdmin.from('order_pickup_otps').delete().in('order_id', stopIds);
    for (const id of stopIds) await ensureOrderRoutePolyline(id);

    revalidatePath('/admin/orders');
    revalidatePath('/admin/reports');
    revalidatePath(`/track/order/${orderId}`);
    return { success: true };
  } catch (err) {
    logger.error('[verifyPickupCodeForOrder] failed:', err);
    return { success: false, error: 'Failed to verify pickup code' };
  }
}

export async function verifyPickupOtp(sessionToken: string, orderId: string, riderId: string, code: string) {
  if (!isValidUUID(orderId) || !isValidUUID(riderId)) {
    return { success: false, error: 'Invalid order or rider ID' };
  }
  if (!code || !/^[0-9]+$/.test(code.trim())) {
    return { success: false, error: 'Enter the code shown to the restaurant' };
  }
  const session = await verifyRiderToken(sessionToken);
  if (!session.success) return { success: false, error: session.error };
  if (!session.session || session.session.id !== riderId) {
    return { success: false, error: 'Unauthorized: rider session does not match' };
  }
  const orderLimit = rateLimit(`pickup_otp_order_${orderId}`, 10);
  const riderLimit = rateLimit(`pickup_otp_rider_${riderId}`, 10);
  if (!orderLimit.allowed || !riderLimit.allowed) {
    return { success: false, error: 'Too many pickup code attempts. Try again shortly.', remainingAttempts: 0 };
  }
  const riderCheck = await verifyRiderExists(riderId, sessionToken);
  if (!riderCheck.success) return riderCheck;
  return verifyPickupCodeForOrder(orderId, code.trim(), riderId, { requireOwnership: true, setRiderStartedAt: true });
}

export async function verifyPickupOtpByOwner(orderId: string, code: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(orderId)) {
    return { success: false, error: 'Invalid order ID' };
  }
  if (!code || !/^[0-9]+$/.test(code.trim())) {
    return { success: false, error: 'Enter the code the rider shows you' };
  }
  const orderLimit = rateLimit(`pickup_otp_order_${orderId}`, 10);
  if (!orderLimit.allowed) {
    return { success: false, error: 'Too many pickup code attempts. Try again shortly.', remainingAttempts: 0 };
  }
  return verifyPickupCodeForOrder(orderId, code.trim(), '', { requireOwnership: false, setRiderStartedAt: false });
}

export async function getRiderPickupOtp(sessionToken: string, orderId: string, riderId: string) {
  if (!isValidUUID(orderId) || !isValidUUID(riderId)) {
    return { success: false, error: 'Invalid order or rider ID' };
  }
  const session = await verifyRiderToken(sessionToken);
  if (!session.success) return { success: false, error: session.error };
  if (!session.session || session.session.id !== riderId) {
    return { success: false, error: 'Unauthorized: rider session does not match' };
  }
  const readLimit = rateLimit(`pickup_otp_read_${orderId}_${riderId}`, 20);
  if (!readLimit.allowed) {
    return { success: false, error: 'Too many requests — slow down.' };
  }

  const { data: order } = await supabaseAdmin
    .from('orders')
    .select('rider_id, order_status')
    .eq('id', orderId)
    .single();
  if (order?.rider_id !== riderId) return { success: false, error: 'Not your order' };
  if (order?.order_status !== 'awaiting_pickup_otp') {
    return { success: false, error: 'Order is not awaiting a pickup code' };
  }

  const { data, error: otpErr } = await supabaseAdmin
    .from('order_pickup_otps')
    .select('otp_code, otp_code_enc, expires_at')
    .eq('order_id', orderId)
    .single();
  if (otpErr && otpErr.code === 'PGRST116') {
    return { success: false, error: 'No pickup code issued. Tap Arrived again.' };
  }
  if (otpErr) return { success: false, error: otpErr.message };

  const legacyPlaintext = typeof data?.otp_code === 'string' && /^[0-9]{4,10}$/.test(data.otp_code) ? data.otp_code : null;
  const otp = decryptPickupOtp(data?.otp_code_enc) ?? legacyPlaintext;
  if (!otp) return { success: false, error: 'Pickup code unavailable — ask the restaurant to re-issue it.' };
  return { success: true, data: { otp, expiresAt: data?.expires_at ?? null } };
}
```

Careful invariant: `{ requireOwnership: false }` + rider read path — the owner flow NEVER sets `rider_started_at` (that timestamp means "rider en route"); only `pickup_otp_verified_at`.
- [ ] **Step 3: New unit tests `src/tests/unit/actions/pickupOtpFlip.test.ts`** (clone the harness from `vc-2.4-pickup-otp-hardening.test.ts:30-87`: same installFromMock with `ordersSingle/otpsSingle/otpsUpsert/otpsUpdateEq/otpsDeleteIn`, `mockVerifyAdminSession` + `mockVerifyRiderToken`, `mockRateLimit` with controllable allow + reset `_store` in `afterEach` via `_store.clear()`). Tests:

```ts
  it('owner verify flips status + proof but NEVER rider_started_at (payload keys)', async () => {
    ordersSingle.mockResolvedValue({ data: { rider_id: RIDER, order_status: 'awaiting_pickup_otp', batch_id: null }, error: null });
    otpsSingle.mockResolvedValue({ data: { otp_code: hashPickupOtp(REAL, ORDER), attempts: 0, expires_at: future(), locked_until: null }, error: null });
    mocks.ordersUpdate.mockResolvedValue({ data: [{ id: ORDER }], error: null });
    mockVerifyAdminSession.mockResolvedValue({ success: true, session: {} });
    mockRateLimit.mockReturnValue({ allowed: true, remaining: 9 });

    const res = await verifyPickupOtpByOwner(ORDER, REAL);
    expect(res.success).toBe(true);
    const payload = mocks.ordersUpdate.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.order_status).toBe('out_for_delivery');
    expect(payload.pickup_otp_verified_at).toBeTruthy();
    expect(payload.rider_started_at).toBeUndefined(); // rider-en-route marker belongs to the rider path only
    expect(mocks.otpsDeleteIn).toHaveBeenCalled();
  });

  it('owner verify: wrong code → remainingAttempts 2 and NO order update', async () => { /* otpsSingle real-hash row, verifyPickupOtpByOwner(ORDER, '000000') → success:false, remainingAttempts:2, ordersUpdate not called, otpsUpdateEq called */ });

  it('owner verify: 11th attempt inside the window is refused before touching the otp row', async () => {
    mockRateLimit.mockReturnValueOnce({ allowed: true, remaining: 1 }).mockReturnValue({ allowed: false, remaining: 0 });
    const res = await verifyPickupOtpByOwner(ORDER, '123456');
    expect(res.success).toBe(false);
    expect(res.remainingAttempts).toBe(0);
    expect(mocks.otpsSingle).not.toHaveBeenCalled();
  });

  it('owner verify refuses when the order has no rider and when status is not awaiting', async () => {
    ordersSingle.mockResolvedValue({ data: { rider_id: null, order_status: 'awaiting_pickup_otp', batch_id: null }, error: null });
    expect((await verifyPickupOtpByOwner(ORDER, '123456')).error).toBe('Order has no rider assigned');
    ordersSingle.mockResolvedValue({ data: { rider_id: RIDER, order_status: 'ready', batch_id: null }, error: null });
    expect((await verifyPickupOtpByOwner(ORDER, '123456')).error).toBe('Order is not awaiting a pickup code');
  });

  it('rider path via verifyPickupOtp STILL sets rider_started_at (regression pin)', async () => {
    mockVerifyRiderToken.mockResolvedValue({ success: true, session: { id: RIDER } });
    mockRateLimit.mockReturnValue({ allowed: true, remaining: 9 });
    mockRiderExistsOk();
    ordersSingle.mockResolvedValue({ data: { rider_id: RIDER, order_status: 'awaiting_pickup_otp', batch_id: null }, error: null });
    otpsSingle.mockResolvedValue({ data: { otp_code: hashPickupOtp(REAL, ORDER), attempts: 0, expires_at: future(), locked_until: null }, error: null });
    mocks.ordersUpdate.mockResolvedValue({ data: [{ id: ORDER }], error: null });
    const res = await verifyPickupOtp('tok', ORDER, RIDER, REAL);
    expect(res.success).toBe(true);
    const payload = mocks.ordersUpdate.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.rider_started_at).toBeTruthy();
    expect(payload.pickup_otp_verified_at).toBeTruthy();
  });

  it('getRiderPickupOtp: happy, legacy fallback, other-rider refusal, anon refusal, rate-limit', async () => {
    mockVerifyRiderToken.mockResolvedValue({ success: true, session: { id: RIDER } });
    mockRateLimit.mockReturnValue({ allowed: true, remaining: 19 });
    ordersSingle.mockResolvedValue({ data: { rider_id: RIDER, order_status: 'awaiting_pickup_otp' }, error: null });
    otpsSingle.mockResolvedValue({ data: { otp_code: hashPickupOtp(REAL, ORDER), otp_code_enc: encryptPickupOtp(REAL), expires_at: future() }, error: null });
    const ok = await getRiderPickupOtp('tok', ORDER, RIDER);
    expect(ok.success).toBe(true);
    expect(ok.data?.otp).toBe(REAL);
    expect(ok.data?.otp).toMatch(/^[0-9]{6}$/); // never a 64-hex hash

    ordersSingle.mockResolvedValue({ data: { rider_id: OTHER, order_status: 'awaiting_pickup_otp' }, error: null });
    expect((await getRiderPickupOtp('tok', ORDER, RIDER)).error).toBe('Not your order');

    mockVerifyRiderToken.mockResolvedValue({ success: false, error: 'Session expired' });
    expect((await getRiderPickupOtp('tok', ORDER, RIDER)).success).toBe(false);

    mockVerifyRiderToken.mockResolvedValue({ success: true, session: { id: RIDER } });
    mockRateLimit.mockReturnValue({ allowed: false, remaining: 0 });
    expect((await getRiderPickupOtp('tok', ORDER, RIDER)).error).toMatch(/slow down/i);
  });

  it('getRiderPickupOtp: legacy plaintext row still readable (no enc)', async () => {
    ordersSingle.mockResolvedValue({ data: { rider_id: RIDER, order_status: 'awaiting_pickup_otp' }, error: null });
    otpsSingle.mockResolvedValue({ data: { otp_code: '4321', otp_code_enc: null, expires_at: future() }, error: null });
    const res = await getRiderPickupOtp('tok', ORDER, RIDER);
    expect(res.data?.otp).toBe('4321');
  });
```

- [ ] **Step 4: Verify existing suites untouched & green** — `npx vitest run src/tests/unit/actions/pickupOtpActions.test.ts src/tests/unit/security/vc-2.4-pickup-otp-hardening.test.ts src/tests/unit/actions/ownerPickupOtp.test.ts src/tests/unit/actions/pickupOtpFlip.test.ts`. If the flip harness gets rate-limit rejections from lingering `_store` state, clear via imported `_store.clear()` in `afterEach` (same file as vc-2.4 does).
- [ ] **Step 5: Commit** — `git add src/app/actions/riderActions.server.ts src/tests/unit/actions/pickupOtpFlip.test.ts && git commit -m "feat(trial-polish): owner-side pickup verify + rider-side code read (shared core)"`

---

### Task 15: Owner `PickupOtpPanel` display → verify panel — TDD

**Files:**
- Modify: `src/components/owner/PickupOtpPanel.tsx` (64-line rewrite, same export name; mount unchanged at `OrderCard.tsx:456-458`)
- Create: `src/tests/unit/components/PickupOtpPanel.test.tsx`

- [ ] **Step 1: Failing component test** (mock `getOrderPickupOtp` + `verifyPickupOtpByOwner` from `@/app/actions/ownerActions`, ToastProvider push):

```tsx
  it('never displays the code and verifies the entered code', async () => {
    getOrderPickupOtp.mockResolvedValue({ success: true, data: { otp: null, expiresAt: '2026-10-31T10:05:00.000Z', attempts: 0, lockedUntil: null } });
    verifyPickupOtpByOwner.mockResolvedValue({ success: true });
    render(<PickupOtpPanel orderId="o1" />);
    const input = await screen.findByLabelText('Owner pickup code');
    expect(screen.getByText(/^Waiting for the rider to show the code/i)).toBeInTheDocument();
    await userEvent.type(input, '24680');
    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(verifyPickupOtpByOwner).toHaveBeenCalledWith('o1', '24680'));
    await waitFor(() => expect(screen.getByText('Pickup verified')).toBeInTheDocument());
    expect(screen.queryByText(/Open the sealed code/i)).not.toBeInTheDocument();
  });

  it('surfaces wrong-code errors with remaining attempts from the server', async () => {
    verifyPickupOtpByOwner.mockResolvedValue({ success: false, error: 'Incorrect code', remainingAttempts: 2 });
    render(<PickupOtpPanel orderId="o1" />);
    await userEvent.type(await screen.findByLabelText('Owner pickup code'), '111111');
    await userEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(screen.getByText(/Incorrect code/)).toBeInTheDocument());
    expect(screen.getByText(/2 attempts left/)).toBeInTheDocument();
  });

  it('shows the lockout state and disables input when locked', async () => {
    getOrderPickupOtp.mockResolvedValue({ success: true, data: { otp: null, expiresAt: null, attempts: 3, lockedUntil: '2036-01-01T00:00:00.000Z' } });
    render(<PickupOtpPanel orderId="o1" />);
    await waitFor(() => expect(screen.getByText(/Too many wrong codes/i)).toBeInTheDocument());
    expect(screen.getByLabelText('Owner pickup code')).toBeDisabled();
  });
```

(Design note: the panel still polls `getOrderPickupOtp`, but only for `attempts`/`lockedUntil` — the `otp` value is deliberately never rendered.)
- [ ] **Step 2: Implement `PickupOtpPanel.tsx` rewrite:**

```tsx
'use client';

import { useEffect, useState } from 'react';
import { getOrderPickupOtp, verifyPickupOtpByOwner } from '@/app/actions/ownerActions';
import { ShieldCheck } from 'lucide-react';

export default function PickupOtpPanel({ orderId }: { orderId: string }) {
  const [code, setCode] = useState('');
  const [verified, setVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [meta, setMeta] = useState<{ attempts: number; lockedUntil: string | null; expiresAt: string | null }>({ attempts: 0, lockedUntil: null, expiresAt: null });
  const [displayError, setDisplayError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const poll = async () => {
      try {
        const res = await getOrderPickupOtp(orderId);
        if (!active || !res.success || !res.data) return;
        setMeta({ attempts: res.data.attempts ?? 0, lockedUntil: res.data.lockedUntil ?? null, expiresAt: res.data.expiresAt ?? null });
      } catch { /* transient — retry next poll */ }
    };
    poll();
    const interval = setInterval(poll, 5000);
    return () => { active = false; clearInterval(interval); };
  }, [orderId]);

  const locked = !!meta.lockedUntil && new Date(meta.lockedUntil).getTime() > Date.now();

  const submit = async () => {
    if (!/^\d+$/.test(code)) { setDisplayError('Enter the code the rider shows you'); return; }
    setBusy(true);
    setDisplayError(null);
    try {
      const res = await verifyPickupOtpByOwner(orderId, code);
      if (res.success) { setVerified(true); } else {
        setDisplayError(res.error ? `${res.error}${res.remainingAttempts != null ? ` (${res.remainingAttempts} attempts left)` : ''}` : 'Verification failed');
        setCode('');
      }
    } catch {
      setDisplayError('A network error occurred. Please try again.');
    } finally { setBusy(false); }
  };

  if (verified) {
    return (
      <div className="mt-4 p-4 bg-green-50 border border-green-200 rounded-2xl flex items-center gap-3">
        <ShieldCheck size={20} className="text-green-600" />
        <div>
          <p className="text-sm font-bold text-green-700">Pickup verified</p>
          <p className="text-xs text-green-600">Order released to the rider.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-4 p-4 bg-blue-50 border border-blue-200 rounded-2xl">
      <p className="text-xs font-semibold text-blue-700 uppercase tracking-wider mb-2">Verify the rider&apos;s pickup code</p>
      {locked ? (
        <p className="text-sm text-red-600 font-semibold">
          Too many wrong codes. Try again shortly.
        </p>
      ) : (
        <>
          <p className="text-xs text-blue-600 mb-2">Waiting for the rider to show the code. Type it here to release the order.</p>
          <input
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            aria-label="Owner pickup code"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            placeholder="e.g. 24680"
            className="w-full py-3 px-4 bg-white border border-blue-200 rounded-xl text-slate-900 text-center text-2xl tracking-[0.3em] outline-none focus:border-blue-500"
          />
          {meta.attempts > 0 && !displayError && <p className="text-xs text-blue-600 mt-1">Wrong attempts: {meta.attempts}</p>}
          {displayError && <p className="text-xs text-red-600 mt-1">{displayError}</p>}
          <button onClick={submit} disabled={busy || !!locked} className="mt-2 w-full py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold uppercase tracking-wider disabled:opacity-50">
            {busy ? 'Verifying…' : 'Verify'}
          </button>
        </>
      )}
    </div>
  );
}
```

- [ ] **Step 3: Verify** — `npx vitest run src/tests/unit/components/PickupOtpPanel.test.tsx` → PASS (3 tests). NOTE: after success the panel renders the green "Pickup verified" state and stops caring about the poll data — assertions above cover both states.
- [ ] **Step 4: Commit** — `git add src/components/owner/PickupOtpPanel.tsx src/tests/unit/components/PickupOtpPanel.test.tsx && git commit -m "feat(trial-polish): owner panel verifies rider-shown pickup code"`

---

### Task 16: Rider `TerminalView` — rider SHOWS code (`PickupCodeDisplay`) page plumbing

**Files:**
- Modify: `src/components/rider/TerminalView.tsx:41-62,64-120,282-284` (remove onVerifyOtp prop + OtpEntry, add PickupCodeDisplay)
- Create: `src/components/rider/PickupCodeDisplay.tsx`
- Modify: `src/app/rider/dashboard/page.tsx` (remove handleVerifyOtp + verifyPickupOtp import + prop)
- Modify (tests): `src/components/rider/TerminalView.test.tsx` (OTP test body + props fixtures) and `src/tests/unit/components/TerminalView.batchNav.test.tsx` (fixture props)

- [ ] **Step 1: Create `src/components/rider/PickupCodeDisplay.tsx`** — rider-side display; imports the new action via the public re-export `@/app/actions/riderActions`:

```tsx
'use client';

import { useEffect, useState } from 'react';
import { getRiderPickupOtp } from '@/app/actions/riderActions';

interface PickupCodeDisplayProps {
  orderId: string;
  sessionToken: string;
  riderId: string;
}

export default function PickupCodeDisplay({ orderId, sessionToken, riderId }: PickupCodeDisplayProps) {
  const [otp, setOtp] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const res = await getRiderPickupOtp(sessionToken, orderId, riderId);
        if (!active) return;
        if (res.success && res.data) {
          setOtp(res.data.otp);
          setExpiresAt(res.data.expiresAt);
          setError(null);
        } else {
          setError(res.error ?? 'Code unavailable');
        }
      } catch {
        if (active) setError('Retrying…');
      }
    };
    load();
    const interval = setInterval(load, 5000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [orderId, sessionToken, riderId]);

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);

  const secsLeft = expiresAt ? Math.max(0, Math.round((new Date(expiresAt).getTime() - now) / 1000)) : 0;

  if (otp === null) {
    return (
      <div className="w-full py-4 bg-[#1C1C1C] border border-[#363636] rounded-xl text-center">
        <p className="text-xs text-[#696969]">{error ?? 'Loading pickup code…'}</p>
      </div>
    );
  }

  return (
    <div className="space-y-2" data-testid="pickup-code-display">
      <p className="text-3xl font-bold tracking-[0.3em] text-white text-center">{otp}</p>
      <p className="text-xs text-[#696969] text-center">
        Show this code to the restaurant to release your next stop{expiresAt ? ` · ${secsLeft}s` : ''}.
      </p>
    </div>
  );
}
```

- [ ] **Step 2: TerminalView swaps direction.** (a) Delete `OtpEntry` (:64-120) fully. (b) Remove `onVerifyOtp` from `TerminalViewProps` (:41-62) and its destructure at :122. (c) Add `import PickupCodeDisplay from './PickupCodeDisplay';`. (d) Replace the branch at :282-284 with:

```tsx
      {order.order_status === 'awaiting_pickup_otp' && (
        <PickupCodeDisplay orderId={order.id} sessionToken={sessionToken} riderId={riderId} />
      )}
```

(`sessionToken`/`riderId` are existing props of TerminalView, no further threading needed.)
- [ ] **Step 3: Rider page cleanup.** In `src/app/rider/dashboard/page.tsx`: delete `verifyPickupOtp` from the import (:5-16), delete `handleVerifyOtp` (:383-403), and remove `onVerifyOtp={handleVerifyOtp}` from the `TerminalView` mount (:498-517). NOTHING else changes — `onDelivered`, `handleArrived` etc. stay.
- [ ] **Step 4: Update `TerminalView.test.tsx`.** Replace the test at :403-423:

```tsx
  it('should show the pickup code for awaiting_pickup_otp status (rider shows, not types)', () => {
    vi.mocked(getRiderPickupOtp).mockResolvedValue({
      success: true,
      data: { otp: '123456', expiresAt: new Date(Date.now() + 60_000).toISOString() },
    } as never);
    render(<TerminalView {...baseProps(withOrderAwaitingOtp)} />);

    return waitFor(() => {
      expect(screen.getByTestId('pickup-code-display')).toBeInTheDocument();
      expect(screen.getByText('123456')).toBeInTheDocument();
      expect(screen.queryByLabelText('Pickup code')).not.toBeInTheDocument();
      expect(screen.queryByText('Confirm pickup')).not.toBeInTheDocument();
    });
  });
```

with `vi.mock('@/app/actions/riderActions', () => ({ getRiderPickupOtp: vi.fn().mockResolvedValue({ success: true, data: { otp: '640', expiresAt: null } }) }))` at file top; remove `onVerifyOtp` from ALL test fixture prop objects (grep the file); keep `baseProps` consistent with the new props interface.
- [ ] **Step 5: Verify** — `npx vitest run src/components/rider/TerminalView.test.tsx` plus rider page unit tests if present; `npm run lint`.
- [ ] **Step 6: Verify again** — `npx vitest run src/components/rider/TerminalView.test.tsx src/tests/unit/components/TerminalView.batchNav.test.tsx`; fix any missing-prop fixture errors (both files remove `onVerifyOtp`, add nothing new).
- [ ] **Step 7: Commit** — `git add src/components/rider src/app/rider/dashboard/page.tsx src/components/rider/TerminalView.test.tsx src/tests/unit/components/TerminalView.batchNav.test.tsx && git commit -m "feat(trial-polish): rider shows pickup code; verification happens on the owner panel"`

---

### Task 17: Flip the DB-backed flows — integration + e2e rewrites

**Files:**
- Modify: `src/tests/integration/lifecycle/full-lifecycle.test.ts` — replace the test `'rider verifies the pickup code -> out_for_delivery + proof'` with the new-direction flow (getRiderPickupOtp → verifyPickupOtpByOwner), keeping the `riders.current_location` step and still asserting `order_status` + `pickup_otp_verified_at` (`rider_started_at` now asserted ABSENT on this path if the owner verified), + hash-shape assertion on `otp_code`:

```ts
  it('owner verifies the rider-shown code -> out_for_delivery + proof (flip)', async () => {
    const { data: otpRow } = await supabase.from('order_pickup_otps').select('otp_code, otp_code_enc').eq('order_id', orderId as string).single();
    const read = await getRiderPickupOtp(riderAToken as string, orderId as string, riderAId as string);
    expect(read.success).toBe(true);
    const code = read.data?.otp as string;
    expect(code).toBeTruthy();
    expect(otpRow?.otp_code).toMatch(/^[0-9a-f]{64}$/); // VC-2.4a: DB remains hash-only
    expect(otpRow?.otp_code).not.toMatch(/^\d/);

    const verify = await verifyPickupOtpByOwner(orderId as string, code);
    expect(verify.success).toBe(true);

    const { data: order } = await supabase.from('orders').select('order_status, rider_started_at, pickup_otp_verified_at').eq('id', orderId as string).single();
    expect(order?.order_status).toBe('out_for_delivery');
    expect(order?.pickup_otp_verified_at).toBeTruthy();
    // rider path alone writes the en-route marker; an owner verification must NOT.
    expect(order?.rider_started_at).not.toBeTruthy();

    await supabase.from('riders').update({ current_location: { lat: 24.79, lng: 85.01 } }).eq('id', riderAId as string);
  }, 45000);
```

(imports change: `verifyPickupOtp` → `getRiderPickupOtp, verifyPickupOtpByOwner`; `decryptPickupOtp` import may go.)
- [ ] **Modify: `src/tests/integration/cod/owner-lifecycle.test.ts`** — swap mock-rider token steps: replace `verifyPickupOtp('mock-rider-token', ...)` with `getRiderPickupOtp(...) → verifyPickupOtpByOwner(...)` (mock rider tokens remain fine for the READ because INT tests stub auth; keep the flow shape).
- [ ] **Modify: `src/tests/e2e/order-lifecycle-hardening.spec.ts:133-200`** — flip the browser flow, reuse the file's existing helpers (`seedOrder`, `mintRiderToken`, `mintAdminToken`, `openRiderDashboard`):

```ts
test('rider-assigned pickup OTP gate is enforced server-side (flip: rider shows, owner verifies)', async ({ page, context }) => {
  test.setTimeout(120000);
  const orderId = await seedOrder({ order_status: 'ready', rider_id: testRiderId, manual_dispatch: true });
  const riderToken = await mintRiderToken({ id: testRiderId, name: `${TEST_PREFIX}_Rider`, phone: TEST_RIDER_PHONE });
  await context.addCookies([{ name: 'rider_session', value: riderToken, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
  await openRiderDashboard(page);

  const arrived = page.locator('button:has-text("Arrived at restaurant")');
  await arrived.waitFor({ timeout: 30000 });
  await arrived.click();

  await expect.poll(async () => {
    const { data } = await supabase.from('orders').select('order_status').eq('id', orderId).single();
    return data?.order_status;
  }, { timeout: 20000 }).toBe('awaiting_pickup_otp');

  // Rider now SHOWS the code (no typing input on this page).
  await expect(page.getByTestId('pickup-code-display')).toBeVisible({ timeout: 20000 });
  const realCode = (await page.getByTestId('pickup-code-display').locator('p').first().innerText()).trim();
  expect(realCode).toMatch(/^\d{4,10}$/);

  // Owner panel verifies.
  const adminPage = await context.newPage();
  const adminToken = await mintAdminToken();
  await context.addCookies([{ name: 'admin_session', value: adminToken, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
  await adminPage.goto('/admin/orders');
  await adminPage.getByLabel('Owner pickup code').waitFor({ timeout: 20000 });

  await adminPage.getByLabel('Owner pickup code').fill(realCode === '000000' ? '111111' : '000000');
  await adminPage.getByRole('button', { name: 'Verify' }).click();
  await expect(adminPage.getByText(/Incorrect code|Too many wrong codes/i)).toBeVisible({ timeout: 15000 });
  const { data: afterWrong } = await supabase.from('orders').select('order_status').eq('id', orderId).single();
  expect(afterWrong?.order_status).toBe('awaiting_pickup_otp');

  await adminPage.getByLabel('Owner pickup code').fill(realCode);
  await adminPage.getByRole('button', { name: 'Verify' }).click();
  await adminPage.getByText('Pickup verified').waitFor({ timeout: 20000 });

  await expect.poll(async () => {
    const { data } = await supabase.from('orders').select('order_status').eq('id', orderId).single();
    return data?.order_status;
  }, { timeout: 20000 }).toBe('out_for_delivery');
  const { data: orderRow } = await supabase.from('orders').select('rider_started_at, pickup_otp_verified_at').eq('id', orderId).single();
  expect(orderRow?.pickup_otp_verified_at).toBeTruthy();
  expect(orderRow?.rider_started_at).toBeNull();

  const { data: remainingOtp } = await supabase.from('order_pickup_otps').select('order_id').eq('order_id', orderId);
  expect(remainingOtp ?? []).toHaveLength(0);
});
```

- [ ] **Step 1: Run** `npx vitest run src/tests/integration/lifecycle/full-lifecycle.test.ts src/tests/integration/cod/owner-lifecycle.test.ts` (DB-gated: verify integration env present per file header; if the gate skips, report the explicit skip reason, never silence).
- [ ] **Step 2: Run** `npx playwright test src/tests/e2e/order-lifecycle-hardening.spec.ts --workers=1` (serial slug emission; not part of smoke PR gate — full-suite).
- [ ] **Step 3: Commit** — `git add src/tests/integration src/tests/e2e/order-lifecycle-hardening.spec.ts && git commit -m "test(trial-polish): flip pickup handover in DB + browser flows"`

---

### Task 18: Behavior verification evidence + final gate (VC-1…VC-6)

**Files:**
- Create: `src/tests/integration/trial-polish-behavior.test.ts` (real-DB; gate + imports copied from `src/tests/integration/cod/owner-lifecycle.test.ts` — same env gating, same explicit-skip-on-missing-DB semantics, never a silent skip)
- Create: `src/tests/e2e/owner-delivery-override.spec.ts`
- Create: `src/tests/e2e/checkout-fee-display.spec.ts` (seeding reuses the localStorage cart/address scaffolding of `src/tests/e2e/cart-persistence.spec.ts` verbatim — open that file and copy its seeding helpers)

- [ ] **Step 1: Integration evidence suite** `src/tests/integration/trial-polish-behavior.test.ts`. Structure: after the DB gate, import actions + service client exactly like the cod owner-lifecycle file. Four describes:

```ts
describe('VC-1 owner-set fees reach the real charge', () => {
  it('quoteOrder prices 2.5 km at the DB-configured slab, not the default', async () => {
    await supabase.from('app_settings').update({
      delivery_fee_upto_2_km: '40', delivery_fee_upto_3_km: '50', delivery_fee_upto_5_km: '60',
      delivery_fee_after_5_base: '20', delivery_fee_after_5_per_km: '9',
    }).eq('id', 'global');
    const quote = await quoteOrder({
      items: [{ id: seedItemId, name: 'Seed item', price: 100, quantity: 1 }],
      total_amount: 999, // client value; server recalculates
      lat: SEED.lat + 0.0225, lng: SEED.lng, delivery_address: 'VC-1 test address',
      phone: '9800000001', payment_method: 'cod',
    });
    expect(quote.success).toBe(true);
    if (quote.success) expect(quote.data.delivery_fee).toBe(50); // 2.5 km → exact DB slab (default would be 35)
  });
  it('restores the defaults afterwards', async () => {
    await supabase.from('app_settings').update({
      delivery_fee_upto_2_km: '30', delivery_fee_upto_3_km: '35', delivery_fee_upto_5_km: '45',
      delivery_fee_after_5_base: '15', delivery_fee_after_5_per_km: '7',
    }).eq('id', 'global');
    const { data } = await supabase.from('app_settings').select('delivery_fee_upto_3_km').eq('id', 'global').single();
    expect(data?.delivery_fee_upto_3_km).toBe('35'); // NUMERIC comes back as string
  });
});

describe('VC-2 hours gate on a real order', () => {
  it('writes hours, blocks createOrder with the exact closed message, restores null', async () => {
    // Deterministic always-closed window: open 10 minutes from now (mod 24h),
    // close 20 minutes after that. "now" can never be inside [now+10, now+20).
    const fmt = (m: number) => `${String(Math.floor((m % 1440) / 60)).padStart(2, '0')}:${String((m % 1440) % 60).padStart(2, '0')}`;
    const nowMin = new Date().getHours() * 60 + new Date().getMinutes();
    const open = fmt(nowMin + 10);
    const close = fmt(nowMin + 20);
    expect(open).not.toBe(close);

    const identical = await updateOperatingHours('12:15', '12:15'); // ambiguous window refused
    expect(identical.success).toBe(false);

    const write = await updateOperatingHours(open, close);
    expect(write.success).toBe(true);
    const { data: saved } = await supabase.from('restaurant_settings').select('open_time, close_time').eq('id', 1).single();
    expect(saved?.open_time).toBe(open); // TIME column read back as HH:MM:SS string → normalize
    expect((saved?.close_time ?? '').slice(0, 5)).toBe(close);

    const refused = await createOrder({
      items: [{ id: seedItemId, name: 'Seed item', price: 100, quantity: 1 }],
      total_amount: 999, lat: SEED.lat + 0.0225, lng: SEED.lng,
      delivery_address: 'VC-2 address', phone: '9800000002', payment_method: 'cod',
    });
    expect(refused.success).toBe(false);
    expect((refused as { error?: string }).error).toBe('Restaurant is currently closed. Please check operating hours.');

    // Gate sits BEFORE the route fetch: a closed restaurant must not spend Google quota.
    const { data: restore } = await supabase.from('restaurant_settings').update({ open_time: null, close_time: null }).eq('id', 1).select().single();
    expect(restore).toMatchObject({ open_time: null, close_time: null });
  }, 45000);
});

describe('VC-3 audited override credits exactly once', () => {
  it('settles, stamps, moves rider aggregates once, and is idempotent on retry with refusals intact', async () => {
    // Seed: rider + COD order out_for_delivery with pickup proof + far GPS far
    // from the delivery pin (rider path would refuse; override must succeed).
    const riderId = await seedTestRider();
    const orderId = await seedCodOrder({ rider_id: riderId, distance_km: 4, withPickupProof: true, outForDelivery: true });
    await supabase.from('riders').update({ current_location: { lat: SEED.lat + 1.0, lng: SEED.lng + 1.0 } }).eq('id', riderId); // > 0.2 km
    const beforeRider = (await supabase.from('riders').select('*').eq('id', riderId).single()).data;
    const beforeOrder = (await supabase.from('orders').select('*').eq('id', orderId).single()).data;

    const first = await ownerConfirmDelivery(orderId, 'rider at door — GPS stale, DB override test');
    expect(first.success).toBe(true);

    const afterOrder = (await supabase.from('orders').select('*').eq('id', orderId).single()).data;
    expect(afterOrder?.order_status).toBe('delivered');
    expect(afterOrder?.delivery_override_at).toBeTruthy();
    expect(afterOrder?.delivery_override_reason).toMatch(/gps stale/i);
    expect(afterOrder?.delivery_override_by).toBe('owner');
    expect(Number(afterOrder?.rider_earning ?? 0)).toBeGreaterThan(0);
    expect(Number(afterOrder?.pickup_otp_verified_at ? 1 : 0)).toBe(1);

    const afterRider = (await supabase.from('riders').select('*').eq('id', riderId).single()).data;
    expect(Number(afterRider?.total_deliveries ?? 0)).toBe(Number(beforeRider?.total_deliveries ?? 0) + 1);

    const retry = await ownerConfirmDelivery(orderId, 'double tap');
    expect(retry.success).toBe(true);
    const retryOlder = (await supabase.from('orders').select('*').eq('id', orderId).single()).data;
    expect(retryOlder?.delivery_override_reason).toBe('rider at door — GPS stale, DB override test'); // stamp NOT overwritten
    const retryRider = (await supabase.from('riders').select('*').eq('id', riderId).single()).data;
    expect(retryRider).toEqual(afterRider); // aggregates unchanged — credited once

    // Refusals: no proof / no rider / wrong status / short reason
    const proofless = await seedCodOrder({ rider_id: riderId, distance_km: 3, withPickupProof: false, outForDelivery: true });
    expect((await ownerConfirmDelivery(proofless, 'no proof order')).error).toMatch(/pickup code was not verified/);
    const riderless = await seedCodOrder({ rider_id: null, distance_km: 3, withPickupProof: true, outForDelivery: true });
    expect((await ownerConfirmDelivery(riderless, 'no rider order')).error).toBe('Order has no rider — use the standard delivered button');
    expect((await ownerConfirmDelivery(orderId, 'x')).error).toMatch(/reason/i);
    void beforeOrder;
  }, 60000);
});

describe('VC-4 flip: rider reads, owner verifies, DB stays hash-only', () => {
  it('issues → rider reads → owner verifies → status/proof set WITHOUT rider_started_at → other-rider + lockout guarded', async () => {
    const riderId = await seedTestRider();
    const orderId = await seedCodOrder({ rider_id: riderId, manualDispatchAwaiting: true }); // awaiting_pickup_otp via dispatchOrder
    await issuePickupOtpForOrder(orderId); // deterministic fresh code row
    const read = await getRiderPickupOtp(RIDER_TOKEN, orderId, riderId);
    expect(read.success).toBe(true);
    const code = read.data?.otp as string;
    expect(code).toMatch(/^[0-9]{4,10}$/);

    const { data: otpRow } = await supabase.from('order_pickup_otps').select('otp_code').eq('order_id', orderId).single();
    expect(otpRow?.otp_code).toMatch(/^[0-9a-f]{64}$/); // VC-2.4a hash-only at rest

    const verify = await verifyPickupOtpByOwner(orderId, code);
    expect(verify.success).toBe(true);
    const { data: order } = await supabase.from('orders').select('order_status, rider_started_at, pickup_otp_verified_at').eq('id', orderId).single();
    expect(order?.order_status).toBe('out_for_delivery');
    expect(order?.pickup_otp_verified_at).toBeTruthy();
    expect(order?.rider_started_at).toBeNull();

    const otherRiderId = await seedTestRider();
    const { data: otpRow2 } = await supabase.from('order_pickup_otps').select('otp_code').eq('order_id', orderId).maybeSingle();
    expect(otpRow2).toBeNull(); // consumed single-use
    void otherRiderId;

    // Rate limit: hammer the owner verify endpooint on a second order.
    const orderId2 = await seedCodOrder({ rider_id: riderId, manualDispatchAwaiting: true });
    for (let i = 0; i < 10; i++) await verifyPickupOtpByOwner(orderId2, '000000');
    expect((await verifyPickupOtpByOwner(orderId2, '111111')).remainingAttempts).toBe(0);
  }, 60000);
});
```

Implementation notes for this file: `seedTestRider`/`seedCodOrder` are the integration harness seeds — copy/adapt the exact INSERT payloads from `cod/owner-lifecycle.test.ts` (`seedOrder`, rider insert with `token_version`, RPC `deliver_order` expectations); `RIDER_TOKEN` is that file's `'mock-rider-token'`-style minted token; `seedItemId` uses that file's seeded menu item. All restores happen in `afterEach` (hours null-out, fee defaults) so suites stay repeatable: UPDATE statements only — never DELETE existing shared rows without confirmation.
- [ ] **Step 2: e2e override spec** `src/tests/e2e/owner-delivery-override.spec.ts` (Playwright, full suite; scaffolding + `mintAdminToken` copied from `order-lifecycle-hardening.spec.ts`). Flow: (1) service-client seed: rider + COD order `out_for_delivery` with `pickup_otp_verified_at` set and rider `current_location` far (>0.2 km) from the order pin; (2) `page.on('dialog', d => d.accept('rider stuck at door — GPS stale'))` BEFORE any prompt; (3) admin cookie → goto `/admin/orders` → dispatched card → click `button:has-text("Override")` inside the card whose text contains the friendly id; (4) `expect.poll` DB: `orders.order_status === 'delivered'` AND `delivery_override_reason === 'rider stuck at door — GPS stale'` AND `rider_earning > 0`; (5) negative: short-reason path — click Override on a second seeded card accepting dialog text `no` → expect the card's error block `Override failed: Give a short reason` visible (dialog accepted quick, no state change: DB status still out_for_delivery).
- [ ] **Step 3: e2e fee-display spec** `src/tests/e2e/checkout-fee-display.spec.ts`: (1) SQL set fee columns 40/50/60/20/9; (2) seed cart + saved-address card with `distanceKm: 2.5` using cart-persistence.spec.ts's localStorage seeding verbatim; (3) `/checkout` → select saved card → `expect(page.getByText(/₹50/))` in the Delivery Fee row and the saved-card badge `₹50 base fee`; (4) SQL restore defaults 30/35/45/15/7 + clear localStorage cleanups.
- [ ] **Step 4: Run the DB integration suite** — `npx vitest run src/tests/integration/trial-polish-behavior.test.ts --config vitest.integration.config.ts` (match the repo's integration runner invocation from `package.json` `test:integration`).
- [ ] **Step 5: Run browser evidence** — `npx playwright test src/tests/e2e/owner-delivery-override.spec.ts src/tests/e2e/checkout-fee-display.spec.ts --workers=1`.
- [ ] **Step 6: Final gate (Tier 3 + VCs + smoke + hardened handover e2e):**

```bash
npm run lint && npm run verify:static && npm run test && npm run build
npm run test:e2e:smoke
npx playwright test src/tests/e2e/order-lifecycle-hardening.spec.ts src/tests/e2e/owner-delivery-override.spec.ts --workers=1
npx vitest run src/tests/integration/trial-polish-behavior.test.ts --config vitest.integration.config.ts
```

SQL evidence dump (paste into session report):
```sql
SELECT delivery_fee_upto_2_km, delivery_fee_upto_3_km, delivery_fee_upto_5_km, delivery_fee_after_5_base, delivery_fee_after_5_per_km FROM app_settings WHERE id='global';
SELECT id, order_status, rider_earning, delivery_override_at, delivery_override_reason, delivery_override_by FROM orders WHERE delivery_override_at IS NOT NULL ORDER BY delivery_override_at DESC LIMIT 5;
SELECT count(*) AS plaintext_otp_rows FROM order_pickup_otps WHERE otp_code ~ '^[0-9]+$';
```

Last query must equal `0` (VC-2.4a: zero plaintext codes at rest).
- [ ] **Step 7: Commit** — `git add src/tests/integration/trial-polish-behavior.test.ts src/tests/e2e/owner-delivery-override.spec.ts src/tests/e2e/checkout-fee-display.spec.ts && git commit -m "test(trial-polish): real-DB + browser behavior evidence for VC-1..VC-6"`

---

## Self-review checklist (run after each task, and once at the end)

1. **Spec coverage** — A → Task 0; B1/B2/B3 (fees migration/lib/config/actions/quote/checkout/settings-form) → Tasks 1-9; C (migration/action/UI/rider-GPS) → Tasks 10-13; D (server core/read/verify, owner panel, rider display, integration + e2e flips) → Tasks 14-17; session-level behavior gates → Task 18. No workstream left unimplemented.
2. **Placeholder scan** — every code step shows full code; no TBDs; typed signatures consistent (`DeliveryFeeConfig` across Tasks 2/3/7/8/9; `verifyPickupCodeForOrder` opts across 14/17/18; `ownerConfirmDelivery` string across 11/12/18).
3. **Type consistency** — DB NUMERIC(10,2) → TS `string`; every `calculateDeliveryFee` consumer passes the config; OrderCard `delivery_override_*` fields come from `getOrdersForOwner().select('*')` (Task 10 types make them visible to `OrderRecord`).
4. **Template/AGENTS gates** — no restaurant-specific values; migrations additive; `razorpay.ts`/`auth.ts` untouched; `.planning/` untouched; verification tiers respected per task; commits per task.

---

## Execution notes

- 19 tasks (0-18), each Tier-1 verified + committed. Tasks 1 & 10 need the migration runner; register BOTH files in ONE commit each (pattern: `feat(trial-polish): …`).
- Task 18 + Task 17 integration runs require the test Supabase (`SUPABASE_DB_URL`/`NEXT_PUBLIC_SUPABASE_URL` for integration env). If unavailable locally, the DB-gated suites must print explicit skip reasons; the final gate is then completed in CI (`integration` nightly) — never claim VC evidence from skipped suites.
- Handoff: use superpowers:subagent-driven-development (one fresh subagent per task, review between tasks) or superpowers:executing-plans (inline batch with checkpoints).
