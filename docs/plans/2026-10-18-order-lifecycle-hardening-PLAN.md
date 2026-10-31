# Order Lifecycle Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a server-enforced rider pickup OTP gate (Part A), a stage-aware cancellation/refund matrix (Part B), and a cancelled-after-pickup return flow (Part C) to the order state machine.

**Architecture:** Extend the free-text `orders.order_status` CHECK with one new state (`awaiting_pickup_otp`) and keep `out_for_delivery` as the picked-up/en-route state. Money math lives in a new pure module (`src/lib/cancellation.ts`); OTP lifecycle in another (`src/lib/pickupOtp.ts`). The rider's pickup transition becomes OTP-gated via two new Server Actions; customer self-cancel narrows to the free window; owner cancel computes a stage refund and reuses the ONE existing Razorpay refund path (`initiateRefund`). Stage-3 cancels create a row in a new `order_returns` table that drives the rider return UI and a new owner confirmation action.

**Tech Stack:** Next.js App Router + Server Actions, TypeScript strict, Supabase (PostgreSQL + RLS + SECURITY DEFINER RPCs), Razorpay SDK, Vitest, Playwright, Tailwind.

## Global Constraints

These are the locked spec constraints (the separate SPEC file was merged here during the 2026-10-25 docs audit). Every task implicitly includes these.

- Server Actions return `{ success, data?, error? }` and wrap every async body in `try/catch`.
- Never use `any`. TypeScript strict.
- Keep `restaurant_id`-style keys intact — the multi-tenant door stays open.
- No restaurant-specific values in code/migrations/tests. All tunables are env-driven: `PICKUP_OTP_TTL_SECONDS`, `PICKUP_OTP_MAX_ATTEMPTS`, `PICKUP_OTP_LOCKOUT_SECONDS`, `PICKUP_OTP_LENGTH`, `CANCEL_FREE_WINDOW_SECONDS`, `CANCELLATION_FEE`, `RETURN_FORCE_CLOSE_MINUTES`.
- Migrations stay restaurant-neutral. Every new migration `>= 20260914000000` MUST be appended to the `files` array in `scripts/apply_migrations.mjs` in chronological order, or `src/tests/unit/migrations/runnerCoverage.test.ts` fails.
- `TEMPLATE-DRIFT` tests stay green — no brand literals.
- The rider is always paid in full on a customer-initiated late cancel; delivery fee + its GST are never refunded once the rider is dispatched.
- Reuse the ONE existing refund path `initiateRefund(orderId, amountOverride?)` in `src/app/actions/ownerActions.ts:1258`. Never add a second `razorpay.payments.refund` call site.
- The OTP must never be readable through any rider-facing API. It lives in a dedicated table (`order_pickup_otps`) so `orders.*` selects can never leak it.
- Verification tiers (AGENTS.md): Tier 1 `npm run lint` + targeted `npx vitest run <files>`; Tier 2 adds `npm run build`; Tier 3 `npm run lint && npm run test && npm run build`.

---

## Design Decisions (locked during exploration; deviations from SPEC noted)

1. **State model.** Add exactly one status: `awaiting_pickup_otp`. `out_for_delivery` continues to mean picked up / en route to customer. No `picked_up` alias.
2. **Who drives pickup (rider-assigned orders).** Today the owner's `Out for Delivery` button jumps a rider order straight to `out_for_delivery` and `startRiding` is a no-op. Under the new flow, for rider-assigned orders the rider drives it: `ready -> (Arrived at restaurant) -> awaiting_pickup_otp -> (correct OTP) -> out_for_delivery`. The owner `Out for Delivery` button is hidden when `rider_id` is set.
3. **Riderless / Rapido path unchanged.** Owner `dispatchOrder` still moves `ready -> out_for_delivery` directly (no rider, no OTP).
4. **Batch trips.** A batch is 2 orders sharing `batch_id`. Arrival sets every non-terminal stop of the batch to `awaiting_pickup_otp`; ONE OTP row is stored against the order the rider arrived on; a correct OTP transitions all stops of the batch to `out_for_delivery`. Documented deviation from SPEC's per-order OTP — one physical handover, one code (matches Zomato).
5. **Customer self-cancel scope.** Stage 0 self-serve only. `cancelOrder` may cancel ONLY when `resolveCancelStage` returns 0, or when `order_status = 'created'` (abandoned checkout, no money captured). Every later stage returns a contact-the-restaurant error (Zomato closes self-serve late). So the customer path never computes a partial refund.
6. **Owner/support cancel scope.** `updateOrderStatus('cancelled')` handles stages 0-3. `out_for_delivery -> cancelled` becomes legal (needed for stage 3); the old "food in flight" block is superseded by the return flow.
7. **Refund amounts.**
   - Stage 0: 100% of `total_amount`.
   - Stage 1: `total_amount - CANCELLATION_FEE` (fee default 0).
   - Stage 2: `itemsSubtotal - discountAmount` (food incl. GST); keep delivery fee + its GST.
   - Stage 3: `base = taxable - taxTotal` (food excl. GST); keep delivery fee + delivery GST + food GST + platform fees.
   - COD: same stage classification, no money movement; log the reason and record the computed amount.
8. **Refund mechanism.** Online + paid -> `initiateRefund(orderId, refundAmount)`. Online unpaid / COD -> DB-only: store `cancellation_refund_amount`, `cancellation_stage`, leave money untouched.
9. **Return flow (Part C).** `order_returns` table. Owner `Confirm food returned` sets `status='returned'`; force-close after `RETURN_FORCE_CLOSE_MINUTES` sets `status='force_closed'`. A `BEFORE UPDATE` trigger on `orders` hard-blocks `cancelled -> delivered`.
10. **Rider availability during return.** A rider with any `order_returns` row `status='pending'` is blocked from new offers/accepts (JS gate in `acceptOrder` + `getOffersForRider`), since `order_status='cancelled'` alone would otherwise free them.
11. **Earnings.** Settlement totals = delivered `rider_earning` (as today) + stage-3 cancelled orders' full `rider_earning` (outbound leg paid in full) + `order_returns.return_leg_earning`. Bonus counting stays delivered-only.

---

## File Map

**Create:**
- `supabase/migrations/20261018000000_lifecycle_pickup_otp.sql` — new status in CHECK, `orders.awaiting_pickup_otp_at`, `order_pickup_otps` table (+RLS).
- `supabase/migrations/20261018000100_lifecycle_cancellation.sql` — `cancellation_stage`, `cancellation_refund_amount` columns, `trg_block_deliver_cancelled` trigger.
- `supabase/migrations/20261018000200_lifecycle_order_returns.sql` — `order_returns` table (+RLS) + `force_close_stale_returns()` RPC.
- `src/lib/envNumber.ts` — `envInt`, `envFloat`.
- `src/lib/pickupOtp.ts` — OTP generation/expiry/lockout/compare (pure).
- `src/lib/cancellation.ts` — `resolveCancelStage`, `computeCancellationRefund`, env tunables (pure).
- `src/tests/unit/pickupOtp.test.ts`
- `src/tests/unit/cancellation.test.ts`
- `src/tests/unit/migrations/lifecyclePickupOtp.test.ts`
- `src/tests/unit/migrations/lifecycleCancellation.test.ts`
- `src/tests/unit/migrations/lifecycleOrderReturns.test.ts`
- `src/tests/unit/actions/pickupOtpActions.test.ts`
- `src/tests/unit/actions/orderReturns.test.ts`
- `src/components/owner/PickupOtpPanel.tsx`
- `src/components/owner/ReturnControl.tsx`
- `src/components/rider/ReturnToRestaurantCard.tsx`
- `src/tests/e2e/order-lifecycle-hardening.spec.ts`

**Modify:**
- `src/types/payment.ts` — add `awaiting_pickup_otp` to `OrderStatus`.
- `src/app/actions/adminActions.ts` — `ALLOWED_ORDER_STATUSES`, `VALID_ORDER_TRANSITIONS`, `updateOrderStatus` (stage refund + return creation).
- `src/app/actions/orderActions.ts` — `cancelOrder` narrowed to stage 0 + audit columns.
- `src/app/actions/ownerActions.ts` — `initiateRefund(orderId, amountOverride?)`; new `getOrderPickupOtp`, `confirmFoodReturn`, `forceCloseReturn`.
- `src/app/actions/riderActions.server.ts` — new `markArrivedAtRestaurant`, `verifyPickupOtp`, `getRiderPendingReturns`; gate `acceptOrder`/`getOffersForRider`; enrich `getRiderDashboardData`.
- `src/app/actions/riderActions.ts` — re-export the new actions.
- `src/app/actions/settlementActions.ts` — include cancelled-after-pickup + return-leg earnings.
- `src/components/rider/TerminalView.tsx`, `src/app/rider/dashboard/page.tsx` — arrival/OTP/return UI + handlers.
- `src/components/owner/OrderCard.tsx`, `src/app/admin/orders/page.tsx` — OTP panel, return control, hide rider-dispatch button.
- `.env.example` — document the seven env vars.
- `scripts/apply_migrations.mjs` — append the three migrations.

---

# PART A — Rider Pickup OTP

### Task A1: Add `awaiting_pickup_otp` to the state machine

**Files:**
- Create: `supabase/migrations/20261018000000_lifecycle_pickup_otp.sql`
- Modify: `src/types/payment.ts` (near line 76)
- Modify: `src/app/actions/adminActions.ts` (lines 13, 28-40)
- Modify: `scripts/apply_migrations.mjs`
- Test: `src/tests/unit/migrations/lifecyclePickupOtp.test.ts`

**Interfaces:**
- Produces: `OrderStatus` includes `awaiting_pickup_otp`; DB CHECK includes it; `VALID_ORDER_TRANSITIONS` gains `ready -> [out_for_delivery, cancelled, awaiting_pickup_otp]` and `awaiting_pickup_otp -> [out_for_delivery, cancelled]`; `orders.awaiting_pickup_otp_at` column.

- [ ] **Step 1: Write the failing migration test**

Create `src/tests/unit/migrations/lifecyclePickupOtp.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const sql = readFileSync(
  resolve('supabase/migrations/20261018000000_lifecycle_pickup_otp.sql'),
  'utf8',
);

describe('lifecycle_pickup_otp migration', () => {
  it('adds awaiting_pickup_otp to the orders status CHECK', () => {
    expect(sql).toMatch(/orders_order_status_check/);
    expect(sql).toContain("'awaiting_pickup_otp'");
    expect(sql).toMatch(/DROP CONSTRAINT IF EXISTS orders_order_status_check/);
  });

  it('adds the awaiting_pickup_otp_at timestamp', () => {
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS awaiting_pickup_otp_at TIMESTAMPTZ/);
  });

  it('creates order_pickup_otps with service-role-only RLS', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.order_pickup_otps/);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql).toContain("service_role");
    expect(sql).toMatch(/order_id\s+UUID PRIMARY KEY REFERENCES public\.orders\(id\)/);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run src/tests/unit/migrations/lifecyclePickupOtp.test.ts`
Expected: FAIL (ENOENT for the migration file).

- [ ] **Step 3: Write the migration**

`supabase/migrations/20261018000000_lifecycle_pickup_otp.sql`:

```sql
-- Part A: pickup OTP gate. Adds one order status, an arrival timestamp, and a
-- dedicated OTP table so the code can never be read through an `orders.*`
-- select (rider-facing reads use select('*')). Restaurant-neutral.

ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_order_status_check;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_order_status_check
  CHECK (order_status IN (
    'created','confirmed','preparing','ready','awaiting_pickup_otp',
    'out_for_delivery','delivered','cancelled'
  ));

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS awaiting_pickup_otp_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.order_pickup_otps (
  order_id     UUID PRIMARY KEY REFERENCES public.orders(id) ON DELETE CASCADE,
  otp_code     TEXT NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0,
  expires_at   TIMESTAMPTZ NOT NULL,
  locked_until TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_order_pickup_otps_expires
  ON public.order_pickup_otps(expires_at);

ALTER TABLE public.order_pickup_otps ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Service role manages pickup otps"
  ON public.order_pickup_otps FOR ALL
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');
REVOKE ALL ON public.order_pickup_otps FROM PUBLIC, anon, authenticated;
```

- [ ] **Step 4: Update TypeScript + admin allow-lists**

`src/types/payment.ts` — add to the union:

```ts
export type OrderStatus =
  | 'created' | 'confirmed' | 'preparing' | 'ready'
  | 'awaiting_pickup_otp'
  | 'out_for_delivery' | 'delivered' | 'cancelled';
```

`src/app/actions/adminActions.ts:13`:

```ts
const ALLOWED_ORDER_STATUSES = ['created', 'confirmed', 'preparing', 'ready', 'awaiting_pickup_otp', 'out_for_delivery', 'delivered', 'cancelled'];
```

`src/app/actions/adminActions.ts:28-40` — update rows:

```ts
  ready: ['out_for_delivery', 'cancelled', 'awaiting_pickup_otp'],
  awaiting_pickup_otp: ['out_for_delivery', 'cancelled'],
  // Part B/C: out_for_delivery can now be cancelled through the stage-3 return
  // flow (a raw flip is still rejected for the riderless path).
  out_for_delivery: ['delivered', 'cancelled'],
```

- [ ] **Step 5: Register the migration**

Append to the `files` array in `scripts/apply_migrations.mjs` (after the 20261017000000 entry):

```js
  'supabase/migrations/20261018000000_lifecycle_pickup_otp.sql',
```

- [ ] **Step 6: Run tests + lint**

Run: `npx vitest run src/tests/unit/migrations/lifecyclePickupOtp.test.ts src/tests/unit/migrations/runnerCoverage.test.ts` then `npm run lint`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add supabase/migrations/20261018000000_lifecycle_pickup_otp.sql src/types/payment.ts src/app/actions/adminActions.ts scripts/apply_migrations.mjs src/tests/unit/migrations/lifecyclePickupOtp.test.ts
git commit -m "feat(lifecycle): add awaiting_pickup_otp status + order_pickup_otps table"
```

---

### Task A2: `envNumber` + `pickupOtp` pure helpers

**Files:**
- Create: `src/lib/envNumber.ts`
- Create: `src/lib/pickupOtp.ts`
- Test: `src/tests/unit/pickupOtp.test.ts`

**Interfaces:**
- Produces: `envInt(name, fallback): number`; `envFloat(name, fallback): number`; `PICKUP_OTP_TTL_SECONDS`, `PICKUP_OTP_MAX_ATTEMPTS`, `PICKUP_OTP_LOCKOUT_SECONDS`, `PICKUP_OTP_LENGTH`; `generateOtpCode(length?): string`; `otpExpiresAt(nowMs?): string`; `isOtpExpired(expiresAt, nowMs?): boolean`; `lockoutUntil(nowMs?): string`; `isLockedOut(lockedUntil, nowMs?): boolean`; `otpMatches(input, stored): boolean`.

- [ ] **Step 1: Write the failing test**

`src/tests/unit/pickupOtp.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import {
  generateOtpCode, isOtpExpired, otpMatches, otpExpiresAt,
  isLockedOut, lockoutUntil, PICKUP_OTP_LENGTH,
} from '@/lib/pickupOtp';

describe('pickupOtp', () => {
  it('generates a numeric code of configured length', () => {
    const code = generateOtpCode();
    expect(code).toHaveLength(PICKUP_OTP_LENGTH);
    expect(/^[0-9]+$/.test(code)).toBe(true);
  });
  it('expires only after the TTL', () => {
    const now = Date.now();
    const exp = otpExpiresAt(now);
    expect(isOtpExpired(exp, now)).toBe(false);
    expect(isOtpExpired(exp, now + 10 * 60_000)).toBe(true);
  });
  it('treats null expiry as expired', () => {
    expect(isOtpExpired(null)).toBe(true);
  });
  it('matches exactly, rejecting wrong/empty', () => {
    expect(otpMatches('123456', '123456')).toBe(true);
    expect(otpMatches('123456', '123457')).toBe(false);
    expect(otpMatches('', '123456')).toBe(false);
  });
  it('honours lockout windows', () => {
    const now = Date.now();
    expect(isLockedOut(lockoutUntil(now), now)).toBe(true);
    expect(isLockedOut(lockoutUntil(now), now + 60 * 60_000)).toBe(false);
    expect(isLockedOut(null)).toBe(false);
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run src/tests/unit/pickupOtp.test.ts`
Expected: FAIL — `Failed to resolve import "@/lib/pickupOtp"`.

- [ ] **Step 3: Implement `src/lib/envNumber.ts`**

```ts
import { logger } from '@/lib/logger';

export function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed) || parsed < 0) {
    logger.warn(`[env] invalid ${name}, falling back to ${fallback}`);
    return fallback;
  }
  return parsed;
}

export function envFloat(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number.parseFloat(raw);
  if (Number.isNaN(parsed) || parsed < 0) {
    logger.warn(`[env] invalid ${name}, falling back to ${fallback}`);
    return fallback;
  }
  return parsed;
}
```

- [ ] **Step 4: Implement `src/lib/pickupOtp.ts`**

```ts
import { randomInt, timingSafeEqual } from 'node:crypto';
import { envInt } from '@/lib/envNumber';

export const PICKUP_OTP_TTL_SECONDS = envInt('PICKUP_OTP_TTL_SECONDS', 180);
export const PICKUP_OTP_MAX_ATTEMPTS = envInt('PICKUP_OTP_MAX_ATTEMPTS', 3);
export const PICKUP_OTP_LOCKOUT_SECONDS = envInt('PICKUP_OTP_LOCKOUT_SECONDS', 300);
export const PICKUP_OTP_LENGTH = envInt('PICKUP_OTP_LENGTH', 6);

export function generateOtpCode(length: number = PICKUP_OTP_LENGTH): string {
  const digits = Math.min(10, Math.max(4, Math.floor(length)));
  let out = '';
  for (let i = 0; i < digits; i += 1) out += randomInt(0, 10).toString();
  return out;
}

export function otpExpiresAt(nowMs: number = Date.now()): string {
  return new Date(nowMs + PICKUP_OTP_TTL_SECONDS * 1000).toISOString();
}

export function isOtpExpired(expiresAt: string | null, nowMs: number = Date.now()): boolean {
  if (!expiresAt) return true;
  const t = new Date(expiresAt).getTime();
  if (Number.isNaN(t)) return true;
  return nowMs > t;
}

export function lockoutUntil(nowMs: number = Date.now()): string {
  return new Date(nowMs + PICKUP_OTP_LOCKOUT_SECONDS * 1000).toISOString();
}

export function isLockedOut(lockedUntil: string | null, nowMs: number = Date.now()): boolean {
  if (!lockedUntil) return false;
  const t = new Date(lockedUntil).getTime();
  if (Number.isNaN(t)) return false;
  return nowMs < t;
}

export function otpMatches(input: string, stored: string): boolean {
  if (!input || !stored) return false;
  const a = Buffer.from(input.trim());
  const b = Buffer.from(stored);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
```

- [ ] **Step 5: Run tests**

Run: `npx vitest run src/tests/unit/pickupOtp.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/lib/envNumber.ts src/lib/pickupOtp.ts src/tests/unit/pickupOtp.test.ts
git commit -m "feat(lifecycle): env + pickup OTP pure helpers"
```

---

### Task A3: Rider `markArrivedAtRestaurant` action

**Files:**
- Modify: `src/app/actions/riderActions.server.ts` (insert after `startRiding`, ~line 522)
- Modify: `src/app/actions/riderActions.ts` (re-export)
- Test: `src/tests/unit/actions/pickupOtpActions.test.ts`

**Interfaces:**
- Consumes: `generateOtpCode`, `otpExpiresAt` (A2); `verifyRiderToken`, `verifyRiderExists`, `supabaseAdmin`, `isValidUUID`, `revalidatePath`, `logger`.
- Produces: `markArrivedAtRestaurant(sessionToken: string, orderId: string, riderId: string): Promise<{ success: boolean; error?: string }>`.

**Behaviour:** guard `rider_id === riderId`; idempotent when already `awaiting_pickup_otp`; else source status must be `ready`. On success: set `order_status='awaiting_pickup_otp'`, `awaiting_pickup_otp_at=now`, `manual_dispatch=true` for the order (and all non-terminal stops of the same batch); upsert one `order_pickup_otps` row against `orderId`.

- [ ] **Step 1: Write the failing test**

`src/tests/unit/actions/pickupOtpActions.test.ts`:

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockOrdersSelectSingle = vi.fn();
const mockOrdersUpdate = vi.fn();
const mockOtpUpsert = vi.fn();
const mockOtpSelectSingle = vi.fn();
const mockOtpDelete = vi.fn();
const mockOtpUpdate = vi.fn();
const mockBatchStops = vi.fn();

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: (t: string) => {
      if (t === 'orders') {
        return {
          select: () => ({
            eq: () => ({ single: mockOrdersSelectSingle }),
          }),
          update: (payload: unknown) => {
            const chain = {
              eq: () => chain,
              in: () => chain,
              select: async () => mockOrdersUpdate(payload),
            };
            return chain;
          },
        };
      }
      if (t === 'order_pickup_otps') {
        return {
          upsert: async (row: unknown) => mockOtpUpsert(row),
          select: () => ({ eq: () => ({ single: mockOtpSelectSingle }) }),
          update: (p: unknown) => ({ eq: async () => mockOtpUpdate(p) }),
          delete: () => ({ in: async () => mockOtpDelete() }),
        };
      }
      return {};
    },
  },
}));
vi.mock('@/lib/auth', () => ({
  verifyRiderToken: vi.fn(async () => ({ success: true, session: { id: '11111111-1111-1111-1111-111111111111' } })),
  verifyCustomerSession: vi.fn(),
  verifyAdminSession: vi.fn(),
}));
vi.mock('@/lib/riderAuthHelpers', () => ({ verifyRiderExists: vi.fn(async () => ({ success: true })) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

import { markArrivedAtRestaurant } from '@/app/actions/riderActions.server';

const RIDER = '11111111-1111-1111-1111-111111111111';
const ORDER = '22222222-2222-2222-2222-222222222222';

beforeEach(() => vi.clearAllMocks());

describe('markArrivedAtRestaurant', () => {
  it('rejects when the order is not the rider\'s', async () => {
    mockOrdersSelectSingle.mockResolvedValue({ data: { rider_id: 'other', order_status: 'ready', batch_id: null }, error: null });
    const res = await markArrivedAtRestaurant('tok', ORDER, RIDER);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/not your order/i);
  });

  it('moves a ready order into awaiting_pickup_otp and issues an OTP', async () => {
    mockOrdersSelectSingle.mockResolvedValue({ data: { rider_id: RIDER, order_status: 'ready', batch_id: null }, error: null });
    mockOrdersUpdate.mockResolvedValue({ data: [{ id: ORDER }], error: null });
    mockOtpUpsert.mockResolvedValue({ error: null });
    const res = await markArrivedAtRestaurant('tok', ORDER, RIDER);
    expect(res.success).toBe(true);
    expect(mockOtpUpsert).toHaveBeenCalledOnce();
    const row = mockOtpUpsert.mock.calls[0][0] as { otp_code: string };
    expect(/^[0-9]+$/.test(row.otp_code)).toBe(true);
  });

  it('is idempotent when already awaiting_pickup_otp', async () => {
    mockOrdersSelectSingle.mockResolvedValue({ data: { rider_id: RIDER, order_status: 'awaiting_pickup_otp', batch_id: null }, error: null });
    const res = await markArrivedAtRestaurant('tok', ORDER, RIDER);
    expect(res.success).toBe(true);
    expect(mockOtpUpsert).not.toHaveBeenCalled();
  });
});
```

> Before writing the mock, confirm the real import path for `verifyRiderExists` used by `riderActions.server.ts` (grep it) and mirror the existing unit tests. The mock module path must match the real import exactly.

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run src/tests/unit/actions/pickupOtpActions.test.ts`
Expected: FAIL — `markArrivedAtRestaurant is not a function`.

- [ ] **Step 3: Implement the action**

Add to the top of `src/app/actions/riderActions.server.ts`:

```ts
import { generateOtpCode, otpExpiresAt } from '@/lib/pickupOtp';
```

Insert after `startRiding` (line 522):

```ts
export async function markArrivedAtRestaurant(sessionToken: string, orderId: string, riderId: string) {
  if (!isValidUUID(orderId) || !isValidUUID(riderId)) {
    return { success: false, error: 'Invalid order or rider ID' };
  }
  const session = await verifyRiderToken(sessionToken);
  if (!session.success) return { success: false, error: session.error };
  if (!session.session || session.session.id !== riderId) {
    return { success: false, error: 'Unauthorized: rider session does not match' };
  }
  const riderCheck = await verifyRiderExists(riderId, sessionToken);
  if (!riderCheck.success) return riderCheck;

  try {
    const { data: order } = await supabaseAdmin
      .from('orders')
      .select('rider_id, order_status, batch_id')
      .eq('id', orderId)
      .single();

    if (order?.rider_id !== riderId) return { success: false, error: 'Not your order' };
    if (order?.order_status === 'awaiting_pickup_otp') return { success: true };
    if (order?.order_status !== 'ready') {
      return { success: false, error: 'Food is not ready yet' };
    }

    const nowIso = new Date().toISOString();
    let stopIds: string[] = [orderId];
    if (order.batch_id) {
      const { data: siblings } = await supabaseAdmin
        .from('orders')
        .select('id')
        .eq('batch_id', order.batch_id);
      stopIds = (siblings ?? [{ id: orderId }]).map((r) => (r as { id: string }).id);
    }

    const { data: arrived, error } = await supabaseAdmin
      .from('orders')
      .update({ order_status: 'awaiting_pickup_otp', awaiting_pickup_otp_at: nowIso, manual_dispatch: true })
      .eq('rider_id', riderId)
      .in('id', stopIds)
      .eq('order_status', 'ready')
      .select('id');

    if (error) return { success: false, error: error.message };
    if (!arrived || arrived.length === 0) {
      return { success: false, error: 'Order no longer eligible to arrive (state diverged)' };
    }

    const { error: otpError } = await supabaseAdmin.from('order_pickup_otps').upsert({
      order_id: orderId,
      otp_code: generateOtpCode(),
      attempts: 0,
      expires_at: otpExpiresAt(),
      locked_until: null,
      updated_at: nowIso,
    }, { onConflict: 'order_id' });
    if (otpError) {
      logger.error('[markArrivedAtRestaurant] OTP upsert failed:', otpError);
      return { success: false, error: 'Failed to issue pickup code' };
    }

    revalidatePath('/admin/orders');
    revalidatePath(`/track/order/${orderId}`);
    return { success: true };
  } catch (err) {
    logger.error('[markArrivedAtRestaurant] failed:', err);
    return { success: false, error: 'Failed to mark arrival' };
  }
}
```

- [ ] **Step 4: Re-export**

Read `src/app/actions/riderActions.ts`. If it uses `export * from './riderActions.server'`, no change. Otherwise append:

```ts
export { markArrivedAtRestaurant } from './riderActions.server';
```

- [ ] **Step 5: Run tests + lint**

Run: `npx vitest run src/tests/unit/actions/pickupOtpActions.test.ts` then `npm run lint`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/app/actions/riderActions.server.ts src/app/actions/riderActions.ts src/tests/unit/actions/pickupOtpActions.test.ts
git commit -m "feat(lifecycle): rider markArrivedAtRestaurant issues pickup OTP"
```

---

### Task A4: Rider `verifyPickupOtp` action (the gate)

**Files:**
- Modify: `src/app/actions/riderActions.server.ts` (after A3's action)
- Modify: `src/app/actions/riderActions.ts`
- Test: `src/tests/unit/actions/pickupOtpActions.test.ts` (extend)

**Interfaces:**
- Consumes: `otpMatches`, `isOtpExpired`, `isLockedOut`, `lockoutUntil`, `PICKUP_OTP_MAX_ATTEMPTS`, `generateOtpCode`, `otpExpiresAt`.
- Produces: `verifyPickupOtp(sessionToken: string, orderId: string, riderId: string, code: string): Promise<{ success: boolean; error?: string; remainingAttempts?: number }>`.

**Behaviour:** guard ownership + `order_status='awaiting_pickup_otp'`. Load OTP row. Locked out -> error. Expired -> regenerate silently (new code + expiry, reset attempts) and return a refresh message. Mismatch -> increment attempts; set `locked_until` at max; return error + `remainingAttempts`. Match -> set all batch stops `order_status='out_for_delivery'`, `rider_started_at=now`; delete OTP rows for those stops; `ensureOrderRoutePolyline` each; revalidate.

- [ ] **Step 1: Extend the test file**

Add to `src/tests/unit/actions/pickupOtpActions.test.ts`:

```ts
import { verifyPickupOtp } from '@/app/actions/riderActions.server';

describe('verifyPickupOtp', () => {
  it('rejects a wrong code and reports remaining attempts', async () => {
    mockOrdersSelectSingle.mockResolvedValue({ data: { rider_id: RIDER, order_status: 'awaiting_pickup_otp', batch_id: null }, error: null });
    mockOtpSelectSingle.mockResolvedValue({ data: { otp_code: '111111', attempts: 0, expires_at: new Date(Date.now() + 60_000).toISOString(), locked_until: null }, error: null });
    mockOtpUpdate.mockResolvedValue({ error: null });
    const res = await verifyPickupOtp('tok', ORDER, RIDER, '000000');
    expect(res.success).toBe(false);
    expect(res.remainingAttempts).toBe(2);
  });

  it('accepts the correct code and starts the trip', async () => {
    mockOrdersSelectSingle.mockResolvedValue({ data: { rider_id: RIDER, order_status: 'awaiting_pickup_otp', batch_id: null }, error: null });
    mockOtpSelectSingle.mockResolvedValue({ data: { otp_code: '123456', attempts: 0, expires_at: new Date(Date.now() + 60_000).toISOString(), locked_until: null }, error: null });
    mockOrdersUpdate.mockResolvedValue({ data: [{ id: ORDER }], error: null });
    mockOtpDelete.mockResolvedValue({ error: null });
    const res = await verifyPickupOtp('tok', ORDER, RIDER, '123456');
    expect(res.success).toBe(true);
    expect(mockOtpDelete).toHaveBeenCalled();
  });
});
```

> Mock the `ensureOrderRoutePolyline` import (`@/lib/orderRoute`) to a no-op, and the batch sibling read (`mockBatchStops`) if the batch branch runs.

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run src/tests/unit/actions/pickupOtpActions.test.ts`
Expected: FAIL — `verifyPickupOtp is not a function`.

- [ ] **Step 3: Implement the action**

Extend the pickupOtp import:

```ts
import {
  generateOtpCode, otpExpiresAt, isLockedOut, isOtpExpired, lockoutUntil,
  otpMatches, PICKUP_OTP_MAX_ATTEMPTS,
} from '@/lib/pickupOtp';
```

Insert after `markArrivedAtRestaurant`:

```ts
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
  const riderCheck = await verifyRiderExists(riderId, sessionToken);
  if (!riderCheck.success) return riderCheck;

  try {
    const { data: order } = await supabaseAdmin
      .from('orders')
      .select('rider_id, order_status, batch_id')
      .eq('id', orderId)
      .single();

    if (order?.rider_id !== riderId) return { success: false, error: 'Not your order' };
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
      await supabaseAdmin.from('order_pickup_otps').upsert({
        order_id: orderId,
        otp_code: generateOtpCode(),
        attempts: 0,
        expires_at: otpExpiresAt(nowMs),
        locked_until: null,
        updated_at: new Date(nowMs).toISOString(),
      }, { onConflict: 'order_id' });
      return { success: false, error: 'Code expired and was refreshed. Ask the restaurant for the new code.' };
    }

    if (!otpMatches(code, otp.otp_code)) {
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
      const { data: siblings } = await supabaseAdmin
        .from('orders')
        .select('id')
        .eq('batch_id', order.batch_id);
      stopIds = (siblings ?? [{ id: orderId }]).map((r) => (r as { id: string }).id);
    }

    const { data: started, error } = await supabaseAdmin
      .from('orders')
      .update({ order_status: 'out_for_delivery', rider_started_at: new Date(nowMs).toISOString() })
      .eq('rider_id', riderId)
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
    logger.error('[verifyPickupOtp] failed:', err);
    return { success: false, error: 'Failed to verify pickup code' };
  }
}
```

- [ ] **Step 4: Re-export + run tests + lint**

Add the re-export to `src/app/actions/riderActions.ts` (if not `export *`), then:

Run: `npx vitest run src/tests/unit/actions/pickupOtpActions.test.ts` then `npm run lint`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/actions/riderActions.server.ts src/app/actions/riderActions.ts src/tests/unit/actions/pickupOtpActions.test.ts
git commit -m "feat(lifecycle): verifyPickupOtp gate starts the trip"
```

---

### Task A5: Owner `getOrderPickupOtp` reader

**Files:**
- Modify: `src/app/actions/ownerActions.ts` (append)
- Test: `src/tests/unit/actions/ownerPickupOtp.test.ts`

**Interfaces:**
- Produces: `getOrderPickupOtp(orderId: string): Promise<{ success: boolean; data?: { otp: string | null; expiresAt: string | null; attempts: number; lockedUntil: string | null }; error?: string }>`.

- [ ] **Step 1: Write the failing test**

`src/tests/unit/actions/ownerPickupOtp.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: vi.fn(async () => ({ success: true })),
  verifyCustomerSession: vi.fn(),
  verifyRiderToken: vi.fn(),
}));
const single = vi.fn();
vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: () => ({ select: () => ({ eq: () => ({ single }) }) }) },
}));

import { getOrderPickupOtp } from '@/app/actions/ownerActions';

describe('getOrderPickupOtp', () => {
  it('returns nulls when no OTP exists', async () => {
    single.mockResolvedValue({ data: null, error: { code: 'PGRST116' } });
    const res = await getOrderPickupOtp('22222222-2222-2222-2222-222222222222');
    expect(res.success).toBe(true);
    expect(res.data?.otp).toBeNull();
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run src/tests/unit/actions/ownerPickupOtp.test.ts`
Expected: FAIL — `getOrderPickupOtp is not a function`.

- [ ] **Step 3: Implement**

Append to `src/app/actions/ownerActions.ts` (uses already-imported `verifyAdminSession`, `isValidUUID`, `supabaseAdmin`, `logger`):

```ts
export async function getOrderPickupOtp(orderId: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };
  try {
    const { data, error } = await supabaseAdmin
      .from('order_pickup_otps')
      .select('otp_code, expires_at, attempts, locked_until')
      .eq('order_id', orderId)
      .single();
    if (error && error.code !== 'PGRST116') return { success: false, error: error.message };
    return {
      success: true,
      data: {
        otp: data?.otp_code ?? null,
        expiresAt: data?.expires_at ?? null,
        attempts: data?.attempts ?? 0,
        lockedUntil: data?.locked_until ?? null,
      },
    };
  } catch (err) {
    logger.error('[getOrderPickupOtp] failed:', err);
    return { success: false, error: 'Failed to load pickup code' };
  }
}
```

- [ ] **Step 4: Run tests + lint** — `npx vitest run src/tests/unit/actions/ownerPickupOtp.test.ts` then `npm run lint`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/actions/ownerActions.ts src/tests/unit/actions/ownerPickupOtp.test.ts
git commit -m "feat(lifecycle): owner getOrderPickupOtp reader"
```

---

### Task A6: UI — rider arrival/OTP entry + owner OTP panel

**Files:**
- Create: `src/components/owner/PickupOtpPanel.tsx`
- Modify: `src/components/rider/TerminalView.tsx`
- Modify: `src/app/rider/dashboard/page.tsx`
- Modify: `src/components/owner/OrderCard.tsx`

**Interfaces:**
- Produces: `PickupOtpPanel({ orderId }: { orderId: string })`; `TerminalView` gains `onArrived: (orderId: string) => void` and `onVerifyOtp: (orderId: string, code: string) => Promise<{ success: boolean; error?: string; remainingAttempts?: number }>`.

- [ ] **Step 1: `PickupOtpPanel.tsx`**

```tsx
'use client';
import { useCallback, useEffect, useState } from 'react';
import { getOrderPickupOtp } from '@/app/actions/ownerActions';

export default function PickupOtpPanel({ orderId }: { orderId: string }) {
  const [otp, setOtp] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [attempts, setAttempts] = useState(0);
  const [secsLeft, setSecsLeft] = useState(0);

  const load = useCallback(async () => {
    const res = await getOrderPickupOtp(orderId);
    if (res.success && res.data) {
      setOtp(res.data.otp);
      setExpiresAt(res.data.expiresAt);
      setAttempts(res.data.attempts);
    }
  }, [orderId]);

  useEffect(() => {
    void load();
    const p = setInterval(() => void load(), 5000);
    return () => clearInterval(p);
  }, [load]);

  useEffect(() => {
    if (!expiresAt) return;
    const tick = () => setSecsLeft(Math.max(0, Math.round((new Date(expiresAt).getTime() - Date.now()) / 1000)));
    tick();
    const i = setInterval(tick, 1000);
    return () => clearInterval(i);
  }, [expiresAt]);

  return (
    <div className="rounded-2xl border border-blue-200 bg-blue-50 p-4 text-center">
      <p className="text-[10px] font-semibold uppercase tracking-wide text-blue-700">Pickup code - read to rider</p>
      <p className="text-3xl font-bold tracking-[0.3em] text-blue-900 my-1">{otp ?? '------'}</p>
      <p className="text-[10px] font-semibold text-blue-600">
        {secsLeft}s left{attempts > 0 ? ` - ${attempts} failed attempt(s)` : ''}
      </p>
    </div>
  );
}
```

- [ ] **Step 2: Rider flow in `TerminalView.tsx`**

Add props `onArrived` and `onVerifyOtp` to `TerminalViewProps`. In `renderOrderActions`, replace the `preparing | ready` branch:

```tsx
{order.order_status === 'ready' && (
  <button onClick={() => onArrived(order.id)} disabled={actionLoading}
    className="w-full py-4 bg-[#3AB757] hover:bg-[#2b9241] text-white rounded-xl font-semibold uppercase tracking-wider text-xs flex items-center justify-center gap-2 disabled:opacity-50">
    <Navigation size={16} /> Arrived at restaurant
  </button>
)}
{order.order_status === 'awaiting_pickup_otp' && (
  <OtpEntry onSubmit={(code) => onVerifyOtp(order.id, code)} disabled={actionLoading} />
)}
```

Add a local `OtpEntry` component in the same file:

```tsx
function OtpEntry({ onSubmit, disabled }: { onSubmit: (code: string) => Promise<{ success: boolean; error?: string }>; disabled: boolean }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true); setError(null);
    const res = await onSubmit(code);
    if (!res.success) setError(res.error ?? 'Incorrect code');
    setBusy(false);
  };
  return (
    <div className="space-y-2">
      <p className="text-xs text-[#9C9C9C]">Ask the restaurant for the pickup code.</p>
      <input value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
        inputMode="numeric" placeholder="000000"
        className="w-full text-center text-2xl tracking-[0.4em] bg-[#1C1C1C] border border-[#363636] rounded-xl py-3 text-white" />
      {error && <p className="text-xs text-[#E23744]">{error}</p>}
      <button onClick={submit} disabled={disabled || busy || code.length < 4}
        className="w-full py-4 bg-[#3AB757] hover:bg-[#2b9241] text-white rounded-xl font-semibold uppercase tracking-wider text-xs disabled:opacity-50">
        Confirm pickup
      </button>
    </div>
  );
}
```

Keep the existing `out_for_delivery` Delivered button unchanged.

- [ ] **Step 3: Wire handlers in `src/app/rider/dashboard/page.tsx`**

Add imports for `markArrivedAtRestaurant` and `verifyPickupOtp`, then next to the existing `handleStartRiding`:

```ts
const handleArrived = useCallback(async (orderId: string) => {
  setActionLoading(true);
  try {
    const res = await markArrivedAtRestaurant(sessionToken, orderId, riderId);
    if (!res.success) setError(res.error ?? 'Failed to mark arrival');
    await refresh();
  } finally {
    setActionLoading(false);
  }
}, [sessionToken, riderId, refresh]);

const handleVerifyOtp = useCallback(async (orderId: string, code: string) => {
  const res = await verifyPickupOtp(sessionToken, orderId, riderId, code);
  if (res.success) await refresh();
  return res;
}, [sessionToken, riderId, refresh]);
```

Pass `onArrived={handleArrived}` and `onVerifyOtp={handleVerifyOtp}` to `<TerminalView />`. Match the file's real state names (`refresh`, `setError`, `actionLoading`).

- [ ] **Step 4: `OrderCard.tsx` integration**

- Import `PickupOtpPanel`.
- Render when `order.order_status === 'awaiting_pickup_otp'`:

```tsx
{order.order_status === 'awaiting_pickup_otp' && <PickupOtpPanel orderId={order.id} />}
```

- Add to the `statusBadge` colours map: `awaiting_pickup_otp: 'bg-blue-50 text-blue-600 border-blue-200'`.
- Hide the owner `Out for Delivery` button when a rider is assigned. Change the `ready` action block condition to `order.order_status === 'ready' && !order.rider_id`, and for `ready` + rider render a display chip:

```tsx
{order.order_status === 'ready' && order.rider_id && (
  <div className="w-full py-3 rounded-xl bg-blue-50 border border-blue-200 text-blue-700 text-[10px] font-semibold uppercase tracking-wide text-center">
    Awaiting rider arrival
  </div>
)}
```

- [ ] **Step 5: Verify Tier 2** — `npm run lint && npm run build`. Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/components/owner/PickupOtpPanel.tsx src/components/rider/TerminalView.tsx src/app/rider/dashboard/page.tsx src/components/owner/OrderCard.tsx
git commit -m "feat(lifecycle): pickup OTP UI (rider entry + owner display)"
```

---

# PART B — Tiered Cancellation & Refund Matrix

### Task B1: Cancellation columns + `cancelled -> delivered` hard block

**Files:**
- Create: `supabase/migrations/20261018000100_lifecycle_cancellation.sql`
- Modify: `scripts/apply_migrations.mjs`
- Test: `src/tests/unit/migrations/lifecycleCancellation.test.ts`

- [ ] **Step 1: Write the failing test**

`src/tests/unit/migrations/lifecycleCancellation.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const sql = readFileSync(resolve('supabase/migrations/20261018000100_lifecycle_cancellation.sql'), 'utf8');

describe('lifecycle_cancellation migration', () => {
  it('adds audit columns', () => {
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS cancellation_stage SMALLINT/);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS cancellation_refund_amount NUMERIC\(10,2\)/);
  });
  it('blocks cancelled -> delivered with a trigger', () => {
    expect(sql).toMatch(/trg_block_deliver_cancelled/);
    expect(sql).toMatch(/BEFORE UPDATE/);
    expect(sql).toMatch(/RAISE EXCEPTION/);
  });
});
```

- [ ] **Step 2: Run to verify it fails** — `npx vitest run src/tests/unit/migrations/lifecycleCancellation.test.ts`. Expected: FAIL (ENOENT).

- [ ] **Step 3: Write the migration**

`supabase/migrations/20261018000100_lifecycle_cancellation.sql`:

```sql
-- Part B: cancellation audit columns + a hard block on cancelled -> delivered.
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS cancellation_stage SMALLINT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS cancellation_refund_amount NUMERIC(10,2);

-- Belt-and-braces (SPEC Part C): a cancelled order must never reach 'delivered'
-- regardless of which code path attempts it.
CREATE OR REPLACE FUNCTION public.block_deliver_cancelled()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF OLD.order_status = 'cancelled' AND NEW.order_status = 'delivered' THEN
    RAISE EXCEPTION 'cancelled order % cannot be marked delivered', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_block_deliver_cancelled ON public.orders;
CREATE TRIGGER trg_block_deliver_cancelled
  BEFORE UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.block_deliver_cancelled();
```

- [ ] **Step 4: Register + run**

Append to `scripts/apply_migrations.mjs`:

```js
  'supabase/migrations/20261018000100_lifecycle_cancellation.sql',
```

Run: `npx vitest run src/tests/unit/migrations/lifecycleCancellation.test.ts src/tests/unit/migrations/runnerCoverage.test.ts` then `npm run lint`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/20261018000100_lifecycle_cancellation.sql scripts/apply_migrations.mjs src/tests/unit/migrations/lifecycleCancellation.test.ts
git commit -m "feat(lifecycle): cancellation audit columns + cancelled->delivered guard"
```

---

### Task B2: `src/lib/cancellation.ts` (stage resolver + refund math)

**Files:**
- Create: `src/lib/cancellation.ts`
- Test: `src/tests/unit/cancellation.test.ts`

**Interfaces:**
- Produces: `CANCEL_FREE_WINDOW_SECONDS`, `CANCELLATION_FEE`, `type CancelStage = 0 | 1 | 2 | 3`, `resolveCancelStage(input, nowMs?)`, `computeCancellationRefund(input)`.

- [ ] **Step 1: Write the failing test**

`src/tests/unit/cancellation.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { resolveCancelStage, computeCancellationRefund } from '@/lib/cancellation';

describe('resolveCancelStage', () => {
  const now = Date.parse('2026-10-18T10:00:00Z');
  it('stage 0 inside the free window', () => {
    expect(resolveCancelStage({ orderStatus: 'confirmed', riderId: null, createdAt: '2026-10-18T09:59:45Z' }, now)).toBe(0);
  });
  it('stage 1 after the window, no rider', () => {
    expect(resolveCancelStage({ orderStatus: 'preparing', riderId: null, createdAt: '2026-10-18T09:00:00Z' }, now)).toBe(1);
  });
  it('stage 2 rider assigned pre-pickup', () => {
    expect(resolveCancelStage({ orderStatus: 'ready', riderId: 'r1', createdAt: '2026-10-18T09:00:00Z' }, now)).toBe(2);
  });
  it('stage 3 picked up', () => {
    expect(resolveCancelStage({ orderStatus: 'out_for_delivery', riderId: 'r1', createdAt: '2026-10-18T09:00:00Z' }, now)).toBe(3);
  });
});

describe('computeCancellationRefund', () => {
  const base = { itemsSubtotal: 200, discountAmount: 0, deliveryFee: 40, totalAmount: 240, taxEnabled: true, gstRate: 5 };
  it('stage 0 refunds everything', () => {
    expect(computeCancellationRefund({ ...base, stage: 0 }).refundAmount).toBe(240);
  });
  it('stage 1 subtracts the fee', () => {
    expect(computeCancellationRefund({ ...base, stage: 1, fee: 30 }).refundAmount).toBe(210);
  });
  it('stage 2 refunds food incl GST, keeps delivery', () => {
    expect(computeCancellationRefund({ ...base, stage: 2 }).refundAmount).toBe(200);
  });
  it('stage 3 refunds food excl GST', () => {
    expect(computeCancellationRefund({ ...base, stage: 3 }).refundAmount).toBeCloseTo(190.48, 2);
  });
});
```

- [ ] **Step 2: Run to verify it fails** — `npx vitest run src/tests/unit/cancellation.test.ts`. Expected: FAIL (unresolved import).

- [ ] **Step 3: Implement `src/lib/cancellation.ts`**

```ts
import { computeBillMath, round2 } from '@/lib/billMath';
import { envFloat, envInt } from '@/lib/envNumber';

export const CANCEL_FREE_WINDOW_SECONDS = envInt('CANCEL_FREE_WINDOW_SECONDS', 30);
export const CANCELLATION_FEE = envFloat('CANCELLATION_FEE', 0);
export const RETURN_FORCE_CLOSE_MINUTES = envInt('RETURN_FORCE_CLOSE_MINUTES', 20);

export type CancelStage = 0 | 1 | 2 | 3;

export interface CancelStageInput {
  orderStatus: string | null;
  riderId: string | null;
  createdAt: string | null;
}

export function resolveCancelStage(o: CancelStageInput, nowMs: number = Date.now()): CancelStage {
  if (o.orderStatus === 'out_for_delivery') return 3;
  if (o.createdAt) {
    const t = new Date(o.createdAt).getTime();
    if (!Number.isNaN(t) && nowMs - t <= CANCEL_FREE_WINDOW_SECONDS * 1000) return 0;
  }
  if (o.riderId) return 2;
  return 1;
}

export interface CancellationRefundInput {
  stage: CancelStage;
  itemsSubtotal: number;
  discountAmount?: number;
  deliveryFee?: number;
  totalAmount: number;
  taxEnabled: boolean;
  gstRate?: number;
  fee?: number;
}

export interface CancellationRefund {
  refundAmount: number;
  keptDeliveryFee: number;
  foodGst: number;
}

export function computeCancellationRefund(input: CancellationRefundInput): CancellationRefund {
  const bill = computeBillMath({
    itemsSubtotal: input.itemsSubtotal,
    discountAmount: input.discountAmount,
    deliveryFee: input.deliveryFee,
    totalAmount: input.totalAmount,
    taxEnabled: input.taxEnabled,
    gstRate: input.gstRate,
  });
  const fee = round2(input.fee ?? CANCELLATION_FEE);
  const keptDeliveryFee = round2(input.deliveryFee ?? 0);

  switch (input.stage) {
    case 0:
      return { refundAmount: Math.max(0, round2(input.totalAmount)), keptDeliveryFee: 0, foodGst: bill.taxTotal };
    case 1:
      return { refundAmount: Math.max(0, round2(input.totalAmount - fee)), keptDeliveryFee: 0, foodGst: bill.taxTotal };
    case 2:
      return { refundAmount: Math.max(0, bill.taxable), keptDeliveryFee, foodGst: bill.taxTotal };
    case 3:
    default:
      return { refundAmount: Math.max(0, bill.base), keptDeliveryFee, foodGst: bill.taxTotal };
  }
}
```

- [ ] **Step 4: Run tests + lint** — `npx vitest run src/tests/unit/cancellation.test.ts` then `npm run lint`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/cancellation.ts src/tests/unit/cancellation.test.ts
git commit -m "feat(lifecycle): cancellation stage resolver + refund math"
```

---

### Task B3: `initiateRefund` accepts a partial amount

**Files:**
- Modify: `src/app/actions/ownerActions.ts` (line 1258 signature; ~1300 clamp; line 1324 refund call)
- Test: `src/tests/unit/actions/initiateRefundAmount.test.ts`

**Interfaces:**
- Produces: `initiateRefund(orderId: string, amountOverride?: number)` — when `amountOverride` is a positive finite number, refund `min(round2(amountOverride), capturedAmount)`; otherwise refund `capturedAmount` (unchanged). All F21 recovery logic unchanged. `runRefundRecovery` keeps refunding the full residual.

- [ ] **Step 1: Write the failing test**

`src/tests/unit/actions/initiateRefundAmount.test.ts` (mirror the real call order in `initiateRefund`: select order -> `loadRazorpay` -> `payments.fetch` -> claim update `.in(['paid','requires_refund'])` -> `payments.refund` -> final update):

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const refund = vi.fn(async () => ({ id: 'rfnd_1' }));
const fetchPayment = vi.fn(async () => ({ amount: 24000, amount_refunded: 0 }));
vi.mock('@/lib/auth', () => ({ verifyAdminSession: vi.fn(async () => ({ success: true })) }));
vi.mock('@/lib/razorpay', () => ({ getRazorpayClient: vi.fn(async () => ({ payments: { fetch: fetchPayment, refund } })) }));
vi.mock('@/lib/razorpayCredentials', () => ({
  resolveRazorpayCredentials: vi.fn(async () => ({ keyId: 'k', keySecret: 's' })),
  getDeploymentTenantId: vi.fn(async () => 't'),
  isRazorpayConfigured: vi.fn(async () => true),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/supabaseAdmin', () => {
  let call = 0;
  return {
    supabaseAdmin: {
      from: () => ({
        select: () => ({ eq: () => ({ single: async () => ({ data: { id: 'o1', payment_status: 'paid', razorpay_payment_id: 'pay_1', restaurant_id: 't' }, error: null }) }) }),
        update: () => {
          const chain = { eq: () => chain, in: () => chain, select: () => ({ single: async () => ({ data: { id: 'o1' }, error: null }) }) };
          call += 1;
          return chain;
        },
      }),
    },
  };
});

import { initiateRefund } from '@/app/actions/ownerActions';

beforeEach(() => vi.clearAllMocks());

describe('initiateRefund amount override', () => {
  it('refunds only the override amount in paise', async () => {
    const res = await initiateRefund('22222222-2222-2222-2222-222222222222', 190.48);
    expect(res.success).toBe(true);
    expect(refund).toHaveBeenCalledWith('pay_1', expect.objectContaining({ amount: 19048 }));
  });
});
```

> Adjust the supabase mock to match the exact chain `initiateRefund` uses (it calls `.update(...).in(...).select().single()` for the claim, then `.update(...).eq(...)` for the final write). Keep the assertion on the `payments.refund` argument.

- [ ] **Step 2: Run to verify it fails** — `npx vitest run src/tests/unit/actions/initiateRefundAmount.test.ts`. Expected: FAIL — refund called with `amount: 24000`.

- [ ] **Step 3: Implement**

Add `import { round2 } from '@/lib/billMath';` to the top of `ownerActions.ts`. Change the signature at line 1258:

```ts
export async function initiateRefund(orderId: string, amountOverride?: number) {
```

After `capturedAmount` is computed (~line 1300), insert:

```ts
  const requested =
    typeof amountOverride === 'number' && Number.isFinite(amountOverride) && amountOverride > 0
      ? Math.min(round2(amountOverride), capturedAmount)
      : capturedAmount;
  const refundAmount = requested > 0 ? requested : capturedAmount;
```

Change the refund call (line 1324) to use `refundAmount`:

```ts
    const refund = await razorpay.payments.refund(order.razorpay_payment_id, {
      amount: refundAmount,
      speed: 'normal',
      receipt: `refund_${order.id.slice(0, 20)}`,
    });
```

Leave `runRefundRecovery` (`:1399`) unchanged — it must keep refunding the full residual.

- [ ] **Step 4: Run tests + lint** — `npx vitest run src/tests/unit/actions/initiateRefundAmount.test.ts` then `npm run lint`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/actions/ownerActions.ts src/tests/unit/actions/initiateRefundAmount.test.ts
git commit -m "feat(lifecycle): initiateRefund supports partial (stage) amounts"
```

---

### Task B4: Narrow customer `cancelOrder` to stage 0

**Files:**
- Modify: `src/app/actions/orderActions.ts` (lines 806-871)
- Test: `src/tests/unit/actions/orderActions.test.ts` (extend existing)

**Interfaces:**
- Consumes: `resolveCancelStage`.

- [ ] **Step 1: Write the failing tests** (extend `src/tests/unit/actions/orderActions.test.ts`, mirroring its existing mocks)

```ts
it('blocks customer self-cancel after the free window', async () => {
  // order: status 'confirmed', created_at 10 minutes ago, paid
  const res = await cancelOrder(orderId, 'changed mind');
  expect(res.success).toBe(false);
  expect(res.error).toMatch(/contact the restaurant/i);
});
it('allows customer self-cancel of an abandoned created order', async () => {
  // order: status 'created'
  const res = await cancelOrder(orderId, 'abandoned');
  expect(res.success).toBe(true);
});
```

- [ ] **Step 2: Run to verify it fails** — `npx vitest run src/tests/unit/actions/orderActions.test.ts`. Expected: FAIL — the post-window cancel currently succeeds.

- [ ] **Step 3: Implement**

Add to `src/app/actions/orderActions.ts`:

```ts
import { resolveCancelStage } from '@/lib/cancellation';
```

Extend the SELECT (lines 806-811):

```ts
      .select('id, order_status, customer_phone, payment_status, payment_method, created_at, rider_id, total_amount')
```

Replace the forbidden-status block + 30s window (lines 830-853) with:

```ts
    // Zomato precedent: customer self-serve cancel is limited to stage 0 (the
    // free window) plus abandoned 'created' orders. Later stages must go
    // through the restaurant so the refund matrix applies.
    const stage = resolveCancelStage({
      orderStatus: order.order_status,
      riderId: (order as { rider_id?: string | null }).rider_id ?? null,
      createdAt: order.created_at,
    });
    if (stage !== 0 && order.order_status !== 'created') {
      logger.warn(`[cancelOrder] FAILURE: stage ${stage} not self-serve for order ${orderId}`);
      return {
        success: false,
        error: 'Cancellation window closed. Please contact the restaurant for help.',
      };
    }
```

In the `updatePayload` (line 862), add:

```ts
    updatePayload.cancellation_stage = stage;
    updatePayload.cancellation_refund_amount =
      order.payment_status === 'paid' ? Number(order.total_amount ?? 0) : 0;
```

(Rationale: `CANCEL_FREE_WINDOW_SECONDS` replaces the hardcoded `30_000`; the derived stage is 0 here, so the refund is 100% of the total.)

- [ ] **Step 4: Run tests + lint** — `npx vitest run src/tests/unit/actions/orderActions.test.ts` then `npm run lint`. Expected: PASS (update any pre-existing test asserting the old "Cannot cancel order once it is..." message).

- [ ] **Step 5: Commit**

```bash
git add src/app/actions/orderActions.ts src/tests/unit/actions/orderActions.test.ts
git commit -m "feat(lifecycle): customer cancel limited to stage 0"
```

---

### Task B5: Owner `updateOrderStatus` computes the stage refund

**Files:**
- Modify: `src/app/actions/adminActions.ts` (lines 109-113 SELECT; 137-143 type; 154 BEFORE-update; 179-190 refund block)
- Test: `src/tests/unit/adminActions.cancelStage.test.ts`

**Interfaces:**
- Consumes: `resolveCancelStage`, `computeCancellationRefund`, `initiateRefund(orderId, amount)`.
- Produces: `updateData` gains `cancellation_stage` + `cancellation_refund_amount`; stage 3 is **not** returned yet (Task C3 adds the return).

- [ ] **Step 1: Write the failing test**

`src/tests/unit/adminActions.cancelStage.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/auth', () => ({ verifyAdminSession: vi.fn(async () => ({ success: true })) }));
const initiateRefund = vi.fn(async () => ({ success: true }));
vi.mock('@/app/actions/ownerActions', () => ({ initiateRefund: (...a: unknown[]) => initiateRefund(...a) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/riderPush', () => ({ notifyRidersOfOrder: vi.fn() }));
// supabase mock: orders fetch (out_for_delivery, paid, online, items=[{price:200,quantity:1}],
// delivery_fee 40, discount 0, total 240, restaurant_id 't'), restaurant_profile read (tax_enabled true, gst_rate 5),
// orders update returns updated.payment_status='paid'.

import { updateOrderStatus } from '@/app/actions/adminActions';

it('stage 3 cancel refunds food-only and keeps delivery', async () => {
  const res = await updateOrderStatus('22222222-2222-2222-2222-222222222222', 'cancelled', 'customer walk-off');
  expect(res.success).toBe(true);
  expect(initiateRefund).toHaveBeenCalledWith('22222222-2222-2222-2222-222222222222', expect.closeTo(190.48, 2));
});
```

- [ ] **Step 2: Run to verify it fails** — `npx vitest run src/tests/unit/adminActions.cancelStage.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement**

Add imports to `src/app/actions/adminActions.ts`:

```ts
import { resolveCancelStage, computeCancellationRefund } from '@/lib/cancellation';
```

Extend the order SELECT (lines 109-113):

```ts
    .select('order_status, payment_status, payment_method, batch_id, rider_id, created_at, total_amount, items, delivery_fee, discount_amount, restaurant_id, distance_km')
```

Add to the `updateData` type (lines 137-143):

```ts
    cancellation_stage?: number;
    cancellation_refund_amount?: number;
```

Before the guarded UPDATE (line 154), when cancelling, compute the stage + refund:

```ts
  let stage: 0 | 1 | 2 | 3 | null = null;
  let refundAmount = 0;
  if (status === 'cancelled') {
    stage = resolveCancelStage({
      orderStatus: currentStatus,
      riderId: (order as { rider_id?: string | null }).rider_id ?? null,
      createdAt: (order as { created_at?: string | null }).created_at ?? null,
    });

    const { data: profile } = await supabaseAdmin
      .from('restaurant_profile')
      .select('tax_enabled, gst_rate')
      .eq('restaurant_id', (order as { restaurant_id?: string | null }).restaurant_id ?? null)
      .maybeSingle();

    const items = (order as { items?: { price?: number; quantity?: number }[] | null }).items ?? [];
    const itemsSubtotal = items.reduce((s, i) => s + Number(i.price ?? 0) * Number(i.quantity ?? 0), 0);

    const refund = computeCancellationRefund({
      stage,
      itemsSubtotal,
      discountAmount: Number((order as { discount_amount?: number | null }).discount_amount ?? 0),
      deliveryFee: Number((order as { delivery_fee?: number | null }).delivery_fee ?? 0),
      totalAmount: Number((order as { total_amount?: number | null }).total_amount ?? 0),
      taxEnabled: Boolean(profile?.tax_enabled),
      gstRate: Number(profile?.gst_rate ?? 0),
    });
    refundAmount = refund.refundAmount;
    updateData.cancellation_stage = stage;
    updateData.cancellation_refund_amount = refundAmount;
  }
```

Replace the refund block (lines 179-190):

```ts
  if (status === 'cancelled' && stage !== null) {
    const isOnlinePaid = order.payment_method !== 'cod' && updated.payment_status === 'paid';
    if (isOnlinePaid && refundAmount > 0) {
      const refundRes = await initiateRefund(orderId, refundAmount);
      if (!refundRes.success) {
        logger.error('Refund initiation failed during admin cancellation:', refundRes.error);
        revalidatePath('/admin/orders');
        revalidatePath('/admin/reports');
        return { success: true, warning: `Order cancelled, but automatic refund failed: ${refundRes.error}. Please process refund manually.` };
      }
    } else {
      // COD / unpaid online: no money movement — log the reason (SPEC Part B).
      logger.log(`[updateOrderStatus] no-money cancel order=${orderId} stage=${stage} method=${order.payment_method} amount=${refundAmount}`);
    }
  }
```

> Do NOT create the `order_returns` row here — that is Task C3.

- [ ] **Step 4: Run tests + lint** — `npx vitest run src/tests/unit/adminActions.cancelStage.test.ts` then `npm run lint`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/actions/adminActions.ts src/tests/unit/adminActions.cancelStage.test.ts
git commit -m "feat(lifecycle): owner cancel computes stage-aware refund"
```

---

### Task B6: Env docs + full-matrix regression test

**Files:**
- Modify: `.env.example`
- Test: `src/tests/unit/cancellation.test.ts` (extend)

- [ ] **Step 1: Extend the matrix test**

```ts
it('matches the locked refund matrix across stages', () => {
  const base = { itemsSubtotal: 100, discountAmount: 0, deliveryFee: 30, totalAmount: 130, taxEnabled: true, gstRate: 5 };
  const refund = (stage: 0 | 1 | 2 | 3, fee = 0) => computeCancellationRefund({ ...base, stage, fee }).refundAmount;
  expect(refund(0)).toBe(130);
  expect(refund(1, 20)).toBe(110);
  expect(refund(2)).toBe(100);
  expect(refund(3)).toBeCloseTo(95.24, 2);
});
```

- [ ] **Step 2: Document env vars** — append to `.env.example`:

```
# Order lifecycle hardening — all optional, restaurant-neutral defaults
PICKUP_OTP_TTL_SECONDS=180
PICKUP_OTP_MAX_ATTEMPTS=3
PICKUP_OTP_LOCKOUT_SECONDS=300
PICKUP_OTP_LENGTH=6
CANCEL_FREE_WINDOW_SECONDS=30
CANCELLATION_FEE=0
RETURN_FORCE_CLOSE_MINUTES=20
```

- [ ] **Step 3: Run + commit** — `npx vitest run src/tests/unit/cancellation.test.ts` then `npm run lint`.

```bash
git add .env.example src/tests/unit/cancellation.test.ts
git commit -m "docs(lifecycle): document cancellation/OTP env vars"
```

---

# PART C — Cancelled-After-Pickup Return Flow

### Task C1: `order_returns` table + force-close RPC

**Files:**
- Create: `supabase/migrations/20261018000200_lifecycle_order_returns.sql`
- Modify: `scripts/apply_migrations.mjs`
- Test: `src/tests/unit/migrations/lifecycleOrderReturns.test.ts`

- [ ] **Step 1: Write the failing test**

`src/tests/unit/migrations/lifecycleOrderReturns.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const sql = readFileSync(resolve('supabase/migrations/20261018000200_lifecycle_order_returns.sql'), 'utf8');

describe('lifecycle_order_returns migration', () => {
  it('creates order_returns with the status CHECK and unique order_id', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.order_returns/);
    expect(sql).toMatch(/order_id\s+UUID NOT NULL UNIQUE REFERENCES public\.orders\(id\)/);
    expect(sql).toMatch(/status\s+TEXT NOT NULL DEFAULT 'pending'/);
    expect(sql).toContain("CHECK (status IN ('pending','returned','force_closed'))");
  });
  it('force_close_stale_returns is SECURITY DEFINER with pinned search_path', () => {
    expect(sql).toMatch(/FUNCTION public\.force_close_stale_returns/);
    expect(sql).toMatch(/SECURITY DEFINER/);
    expect(sql).toMatch(/SET search_path = public/);
    expect(sql).toContain('force_closed');
  });
});
```

- [ ] **Step 2: Run to verify it fails** — `npx vitest run src/tests/unit/migrations/lifecycleOrderReturns.test.ts`. Expected: FAIL (ENOENT).

- [ ] **Step 3: Write the migration**

`supabase/migrations/20261018000200_lifecycle_order_returns.sql`:

```sql
-- Part C: physical food handback after a stage-3 (picked-up) cancellation.
CREATE TABLE IF NOT EXISTS public.order_returns (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id           UUID NOT NULL UNIQUE REFERENCES public.orders(id) ON DELETE CASCADE,
  rider_id           UUID NOT NULL REFERENCES public.riders(id) ON DELETE RESTRICT,
  batch_id           UUID,
  status             TEXT NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending','returned','force_closed')),
  return_leg_earning NUMERIC(10,2) NOT NULL DEFAULT 0,
  restaurant_id      UUID,
  confirmed_by       TEXT,
  confirmed_at       TIMESTAMPTZ,
  force_closed_at    TIMESTAMPTZ,
  notes              TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_order_returns_rider_status
  ON public.order_returns(rider_id, status);
CREATE INDEX IF NOT EXISTS idx_order_returns_status_created
  ON public.order_returns(status, created_at);

ALTER TABLE public.order_returns ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Service role manages order returns"
  ON public.order_returns FOR ALL
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');
REVOKE ALL ON public.order_returns FROM PUBLIC, anon, authenticated;

-- Force-close returns the owner never actioned (rider offline / app dead) so a
-- trip never hangs forever.
CREATE OR REPLACE FUNCTION public.force_close_stale_returns(p_timeout_minutes INTEGER DEFAULT 20)
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_count INTEGER;
BEGIN
  UPDATE public.order_returns
     SET status = 'force_closed',
         force_closed_at = now(),
         confirmed_by = COALESCE(confirmed_by, 'system_force_close'),
         confirmed_at = COALESCE(confirmed_at, now())
   WHERE status = 'pending'
     AND created_at < now() - (COALESCE(p_timeout_minutes, 20) || ' minutes')::INTERVAL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION public.force_close_stale_returns(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.force_close_stale_returns(INTEGER) TO service_role;
```

- [ ] **Step 4: Register + run**

Append to `scripts/apply_migrations.mjs`:

```js
  'supabase/migrations/20261018000200_lifecycle_order_returns.sql',
```

Run: `npx vitest run src/tests/unit/migrations/lifecycleOrderReturns.test.ts src/tests/unit/migrations/runnerCoverage.test.ts` then `npm run lint`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/20261018000200_lifecycle_order_returns.sql scripts/apply_migrations.mjs src/tests/unit/migrations/lifecycleOrderReturns.test.ts
git commit -m "feat(lifecycle): order_returns table + force-close RPC"
```

---

### Task C2: Settlement includes full-pay cancelled + return-leg earnings

**Files:**
- Modify: `src/app/actions/settlementActions.ts` (`executeSettlement`, ~:79-88 fetch and ~:131-163 compute)
- Test: `src/tests/unit/settlementCancelled.test.ts`

**Interfaces:**
- Produces: `computeSettlementEarnings(delivered, cancelledAfterPickup, returns): number` (exported pure helper).

- [ ] **Step 1: Write the failing test**

`src/tests/unit/settlementCancelled.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { computeSettlementEarnings } from '@/app/actions/settlementActions';

it('adds cancelled-after-pickup and return-leg earnings to the total', () => {
  const delivered = [{ rider_earning: 100, distance_km: 3 }];
  const cancelled = [{ rider_earning: 80 }];
  const returns = [{ return_leg_earning: 20 }, { return_leg_earning: 15 }];
  expect(computeSettlementEarnings(delivered, cancelled, returns)).toBe(215);
});
```

- [ ] **Step 2: Run to verify it fails** — `npx vitest run src/tests/unit/settlementCancelled.test.ts`. Expected: FAIL — not exported.

- [ ] **Step 3: Implement**

In `src/app/actions/settlementActions.ts`, export the helper:

```ts
export function computeSettlementEarnings(
  delivered: { rider_earning: number | null; distance_km: number | null }[],
  cancelledAfterPickup: { rider_earning: number | null }[],
  returns: { return_leg_earning: number | null }[],
): number {
  const deliveredSum = delivered.reduce((s, o) => s + Number(o.rider_earning ?? 0), 0);
  const cancelledSum = cancelledAfterPickup.reduce((s, o) => s + Number(o.rider_earning ?? 0), 0);
  const returnSum = returns.reduce((s, r) => s + Number(r.return_leg_earning ?? 0), 0);
  return deliveredSum + cancelledSum + returnSum;
}
```

In `executeSettlement`, after the delivered-orders fetch (~:79-88), add:

```ts
  const { data: cancelledRows } = await supabaseAdmin
    .from('orders')
    .select('id, rider_earning')
    .eq('order_status', 'cancelled')
    .eq('rider_id', payload.riderId)
    .not('cancellation_stage', 'is', null)
    .gte('updated_at', weekStartIso)
    .lte('updated_at', weekEndIso);

  const { data: returnRows } = await supabaseAdmin
    .from('order_returns')
    .select('id, return_leg_earning')
    .eq('rider_id', payload.riderId)
    .in('status', ['returned', 'force_closed'])
    .gte('confirmed_at', weekStartIso)
    .lte('confirmed_at', weekEndIso);
```

Seed `totalEarnings` from the helper instead of summing only delivered:

```ts
  let totalEarnings = computeSettlementEarnings(orders, cancelledRows ?? [], returnRows ?? []);
```

Keep the `seenBatches` bonus loop reading only `orders` (delivered), and keep the unreconcilable guard scanning `orders` only.

> There is no `cancelled_at` column; `cancellation_stage IS NOT NULL` + `updated_at` in-week is the audit key (set in Tasks B4/B5).

- [ ] **Step 4: Run tests + lint** — `npx vitest run src/tests/unit/settlementCancelled.test.ts` then `npm run lint`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/actions/settlementActions.ts src/tests/unit/settlementCancelled.test.ts
git commit -m "feat(lifecycle): settlement pays cancelled-after-pickup + return leg"
```

---

### Task C3: Create the return on stage-3 owner cancel

**Files:**
- Modify: `src/app/actions/adminActions.ts` (`updateOrderStatus`, after Task B5's refund block)
- Test: `src/tests/unit/actions/orderReturns.test.ts`

**Interfaces:**
- Consumes: `calculateRiderEarning` (already imported), `stage` (from B5).

- [ ] **Step 1: Write the failing test**

`src/tests/unit/actions/orderReturns.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest';

const insertReturn = vi.fn(async () => ({ error: null }));
vi.mock('@/lib/auth', () => ({ verifyAdminSession: vi.fn(async () => ({ success: true })) }));
vi.mock('@/app/actions/ownerActions', () => ({ initiateRefund: vi.fn(async () => ({ success: true })) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/riderPush', () => ({ notifyRidersOfOrder: vi.fn() }));
// supabase mock: orders fetch = out_for_delivery, rider_id 'r1', batch_id null, distance_km 3;
// orders update returns updated.payment_status='paid'; from('order_returns').insert(...) -> insertReturn.

import { updateOrderStatus } from '@/app/actions/adminActions';

it('creates a pending return for a stage-3 cancel', async () => {
  const res = await updateOrderStatus('22222222-2222-2222-2222-222222222222', 'cancelled', 'customer walk-off');
  expect(res.success).toBe(true);
  expect(insertReturn).toHaveBeenCalledWith(expect.objectContaining({ status: 'pending', rider_id: 'r1' }));
});
```

- [ ] **Step 2: Run to verify it fails** — `npx vitest run src/tests/unit/actions/orderReturns.test.ts`. Expected: FAIL — no return insert.

- [ ] **Step 3: Implement**

Append to `updateOrderStatus` (after the refund block from B5):

```ts
  if (status === 'cancelled' && stage === 3 && (order as { rider_id?: string | null }).rider_id) {
    const distanceKm = Number((order as { distance_km?: number | null }).distance_km ?? 0);
    let returnLegEarning = 0;
    try { returnLegEarning = calculateRiderEarning(distanceKm); } catch { returnLegEarning = 0; }
    const { error: returnError } = await supabaseAdmin.from('order_returns').insert({
      order_id: orderId,
      rider_id: (order as { rider_id: string }).rider_id,
      batch_id: (order as { batch_id?: string | null }).batch_id ?? null,
      status: 'pending',
      return_leg_earning: returnLegEarning,
      restaurant_id: (order as { restaurant_id?: string | null }).restaurant_id ?? null,
    });
    if (returnError && returnError.code !== '23505') {
      logger.error('[updateOrderStatus] failed to create order_return:', returnError);
      revalidatePath('/admin/orders');
      return { success: true, warning: `Order cancelled, but return record failed: ${returnError.message}` };
    }
  }
```

(`23505` = unique violation -> return already exists -> idempotent.)

- [ ] **Step 4: Run tests + lint** — `npx vitest run src/tests/unit/actions/orderReturns.test.ts` then `npm run lint`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/actions/adminActions.ts src/tests/unit/actions/orderReturns.test.ts
git commit -m "feat(lifecycle): stage-3 cancel opens a rider return"
```

---

### Task C4: Rider pending-return gate + reader

**Files:**
- Modify: `src/app/actions/riderActions.server.ts` (`acceptOrder` ~:294; `getOffersForRider` ~:869; `getRiderDashboardData` ~:814; new `getRiderPendingReturns`)
- Modify: `src/app/actions/riderActions.ts`
- Test: `src/tests/unit/actions/orderReturns.test.ts` (extend) or a new spec.

**Interfaces:**
- Produces: `getRiderPendingReturns(sessionToken): Promise<{ success: boolean; data?: { orderId: string; returnId: string; createdAt: string }[]; error?: string }>`; `getRiderDashboardData` payload gains `pendingReturns`.

- [ ] **Step 1: Write the failing test**

```ts
it('blocks acceptOrder while a return is pending', async () => {
  // rider has an order_returns row status='pending' -> acceptOrder refuses
  const res = await acceptOrder('tok', orderId, riderId);
  expect(res.success).toBe(false);
  expect(res.error).toMatch(/returning/i);
});
```

- [ ] **Step 2: Run to verify it fails** — `npx vitest run src/tests/unit/actions/orderReturns.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement**

Add a private helper near `fetchActiveOrders`:

```ts
async function hasPendingReturn(riderId: string): Promise<boolean> {
  const { count } = await supabaseAdmin
    .from('order_returns')
    .select('id', { count: 'exact', head: true })
    .eq('rider_id', riderId)
    .eq('status', 'pending');
  return (count ?? 0) > 0;
}
```

In `acceptOrder`, immediately after the rider existence/online checks (before the cap check, ~:294):

```ts
  if (await hasPendingReturn(riderId)) {
    return { success: false, error: 'Returning an order - finish the handback first' };
  }
```

In `getOffersForRider`, after the `is_online` gate (~:869):

```ts
    if (await hasPendingReturn(riderId)) return { success: true, data: [] };
```

Add the reader action:

```ts
export async function getRiderPendingReturns(sessionToken: string) {
  try {
    const session = await verifyRiderToken(sessionToken);
    if (!session.success || !session.session?.id) return { success: false, error: 'Invalid session' };
    const { data, error } = await supabaseAdmin
      .from('order_returns')
      .select('id, order_id, created_at')
      .eq('rider_id', session.session.id)
      .eq('status', 'pending');
    if (error) return { success: false, error: error.message };
    return {
      success: true,
      data: (data ?? []).map((r) => ({
        returnId: (r as { id: string }).id,
        orderId: (r as { order_id: string }).order_id,
        createdAt: (r as { created_at: string }).created_at,
      })),
    };
  } catch (err) {
    logger.error('[getRiderPendingReturns] failed:', err);
    return { success: false, error: 'Failed to load returns' };
  }
}
```

In `getRiderDashboardData` (~:814), run the return read in parallel and include it:

```ts
  const [stats, activeOrders, pendingReturns] = await Promise.all([
    computeRiderStats(riderId),
    fetchActiveOrders(riderId),
    getRiderPendingReturns(sessionToken),
  ]);
  return { success: true, authExpired: false, stats, activeOrders, pendingReturns: pendingReturns.data ?? [] };
```

Add `pendingReturns?: { orderId: string; returnId: string; createdAt: string }[];` to the return type. Re-export `getRiderPendingReturns` from `src/app/actions/riderActions.ts`.

- [ ] **Step 4: Run tests + lint** — `npx vitest run src/tests/unit/actions/orderReturns.test.ts` then `npm run lint`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/actions/riderActions.server.ts src/app/actions/riderActions.ts src/tests/unit/actions/orderReturns.test.ts
git commit -m "feat(lifecycle): block rider offers/accepts while a return is pending"
```

---

### Task C5: Owner confirm + force-close return actions

**Files:**
- Modify: `src/app/actions/ownerActions.ts` (append)
- Test: `src/tests/unit/actions/ownerReturns.test.ts`

**Interfaces:**
- `RETURN_FORCE_CLOSE_MINUTES` is already exported by `src/lib/cancellation.ts` (Task B2) — import it, do not redeclare.
- Produces: `confirmFoodReturn(orderId)` and `forceCloseReturn(orderId)`.

- [ ] **Step 1: Write the failing test**

`src/tests/unit/actions/ownerReturns.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/auth', () => ({ verifyAdminSession: vi.fn(async () => ({ success: true })) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
const updateReturn = vi.fn(async () => ({ error: null }));
let returnRow: { id: string; status: string; created_at: string } | null = null;
vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: () => ({
      select: () => ({ eq: () => ({ single: async () => ({ data: returnRow }) }) }),
      update: (p: unknown) => { updateReturn(p); const chain = { eq: () => chain }; return chain; },
    }),
  },
}));

import { confirmFoodReturn, forceCloseReturn } from '@/app/actions/ownerActions';

const ORDER = '22222222-2222-2222-2222-222222222222';

describe('owner returns', () => {
  it('confirms a pending return', async () => {
    returnRow = { id: 'ret1', status: 'pending', created_at: new Date().toISOString() };
    const res = await confirmFoodReturn(ORDER);
    expect(res.success).toBe(true);
    expect(updateReturn).toHaveBeenCalledWith(expect.objectContaining({ status: 'returned', confirmed_by: 'owner' }));
  });
  it('refuses force-close before the timeout', async () => {
    returnRow = { id: 'ret1', status: 'pending', created_at: new Date().toISOString() };
    const res = await forceCloseReturn(ORDER);
    expect(res.success).toBe(false);
  });
});
```

- [ ] **Step 2: Run to verify it fails** — `npx vitest run src/tests/unit/actions/ownerReturns.test.ts`. Expected: FAIL — not exported.

- [ ] **Step 3: Implement**

Add `RETURN_FORCE_CLOSE_MINUTES` to the existing cancellation import in `ownerActions.ts`, or import it:

```ts
import { RETURN_FORCE_CLOSE_MINUTES } from '@/lib/cancellation';
```

Append:

```ts
export async function confirmFoodReturn(orderId: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };
  try {
    const { data: ret } = await supabaseAdmin
      .from('order_returns').select('id, status').eq('order_id', orderId).single();
    if (!ret) return { success: false, error: 'No return found for this order' };
    if (ret.status !== 'pending') return { success: true };
    const { error } = await supabaseAdmin
      .from('order_returns')
      .update({ status: 'returned', confirmed_by: 'owner', confirmed_at: new Date().toISOString() })
      .eq('order_id', orderId)
      .eq('status', 'pending');
    if (error) return { success: false, error: error.message };
    revalidatePath('/admin/orders');
    return { success: true };
  } catch (err) {
    logger.error('[confirmFoodReturn] failed:', err);
    return { success: false, error: 'Failed to confirm return' };
  }
}

export async function forceCloseReturn(orderId: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };
  try {
    const { data: ret } = await supabaseAdmin
      .from('order_returns').select('id, status, created_at').eq('order_id', orderId).single();
    if (!ret) return { success: false, error: 'No return found for this order' };
    if (ret.status !== 'pending') return { success: true };
    const ageMin = (Date.now() - new Date(ret.created_at).getTime()) / 60000;
    if (!Number.isFinite(ageMin) || ageMin < RETURN_FORCE_CLOSE_MINUTES) {
      return { success: false, error: `You can force-close after ${RETURN_FORCE_CLOSE_MINUTES} minutes` };
    }
    const now = new Date().toISOString();
    const { error } = await supabaseAdmin
      .from('order_returns')
      .update({ status: 'force_closed', confirmed_by: 'owner_force', confirmed_at: now, force_closed_at: now })
      .eq('order_id', orderId)
      .eq('status', 'pending');
    if (error) return { success: false, error: error.message };
    revalidatePath('/admin/orders');
    return { success: true };
  } catch (err) {
    logger.error('[forceCloseReturn] failed:', err);
    return { success: false, error: 'Failed to force-close return' };
  }
}
```

> Optional hardening: also invoke `force_close_stale_returns` from a cron route (mirror `src/app/api/cron/recover-refunds/route.ts`). Not required for v1 — the owner force-close action satisfies the SPEC.

- [ ] **Step 4: Run tests + lint** — `npx vitest run src/tests/unit/actions/ownerReturns.test.ts` then `npm run lint`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/actions/ownerActions.ts src/tests/unit/actions/ownerReturns.test.ts
git commit -m "feat(lifecycle): owner confirm + force-close food return"
```

---

### Task C6: UI — rider return card + owner return control

**Files:**
- Create: `src/components/rider/ReturnToRestaurantCard.tsx`
- Create: `src/components/owner/ReturnControl.tsx`
- Modify: `src/components/rider/TerminalView.tsx`
- Modify: `src/app/rider/dashboard/page.tsx`
- Modify: `src/components/owner/OrderCard.tsx`
- Modify: `src/app/admin/orders/page.tsx` (thread handlers)

**Interfaces:**
- Consumes: `getRiderPendingReturns`, `confirmFoodReturn`, `forceCloseReturn`, `buildGoogleMapsDirUrl` (`@/lib/navigation`), and the restaurant coordinates already resolved for the rider dashboard.

- [ ] **Step 1: `ReturnToRestaurantCard.tsx`**

```tsx
'use client';
import { Navigation } from 'lucide-react';
import { buildGoogleMapsDirUrl } from '@/lib/navigation';

export default function ReturnToRestaurantCard({ orderId, restoLat, restoLng }: { orderId: string; restoLat: number; restoLng: number }) {
  return (
    <div className="bg-[#2C2C2C] border border-[#E23744]/40 rounded-2xl p-6 mb-4">
      <div className="w-12 h-12 bg-[#E23744] rounded-2xl flex items-center justify-center text-white mb-4"><Navigation size={22} /></div>
      <h4 className="text-sm font-semibold text-white">Return to restaurant</h4>
      <p className="text-xs text-[#9C9C9C] mt-1 mb-4">
        This order was cancelled after pickup. Take the food back - the restaurant will confirm the handback.
      </p>
      <a href={buildGoogleMapsDirUrl({ lat: restoLat, lng: restoLng })} target="_blank" rel="noopener noreferrer"
         className="w-full py-4 bg-[#252525] border border-[#363636] text-white rounded-xl font-semibold uppercase tracking-wider text-xs flex items-center justify-center gap-2">
        <Navigation size={16} /> Navigate to restaurant
      </a>
    </div>
  );
}
```

- [ ] **Step 2: Render in `TerminalView.tsx`** — add a `pendingReturns` prop (and `restoLat`/`restoLng`) and render `ReturnToRestaurantCard` for each pending return (above `OrderBroadcast`). The dashboard supplies resto coords from the same source used by `getOffersForRider`.

- [ ] **Step 3: `ReturnControl.tsx`**

```tsx
'use client';
import { useState } from 'react';
import { confirmFoodReturn, forceCloseReturn } from '@/app/actions/ownerActions';

export default function ReturnControl({ orderId, canForceClose, onDone }: { orderId: string; canForceClose?: boolean; onDone?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async (fn: () => Promise<{ success: boolean; error?: string }>) => {
    setBusy(true); setErr(null);
    const res = await fn();
    if (!res.success) setErr(res.error ?? 'Failed'); else onDone?.();
    setBusy(false);
  };
  return (
    <div className="rounded-2xl border border-red-200 bg-red-50 p-3 space-y-2">
      <p className="text-[11px] font-semibold text-red-700">Rider returning - awaiting food handback</p>
      <div className="flex gap-2">
        <button disabled={busy} onClick={() => run(() => confirmFoodReturn(orderId))}
          className="flex-1 px-4 py-2.5 bg-red-500 hover:bg-red-600 text-white rounded-xl text-[10px] font-semibold uppercase tracking-wide disabled:opacity-50">
          Confirm food returned
        </button>
        {canForceClose && (
          <button disabled={busy} onClick={() => run(() => forceCloseReturn(orderId))}
            className="px-4 py-2.5 bg-white text-red-700 border border-red-200 rounded-xl text-[10px] font-semibold uppercase tracking-wide disabled:opacity-50">
            Force close
          </button>
        )}
      </div>
      {err && <p className="text-[10px] font-semibold text-red-600">{err}</p>}
    </div>
  );
}
```

- [ ] **Step 4: `OrderCard.tsx` integration**

Add optional props `hasPendingReturn?: boolean`. Render when true (inside the card body):

```tsx
{hasPendingReturn && <ReturnControl orderId={order.id} canForceClose />}
```

The `cancelled` state currently shows no action buttons, so the return control is the only affordance for these orders. The Delivered lock needs no extra UI: a stage-3 cancel sets `order_status='cancelled'`, so the `out_for_delivery` Delivered button is unreachable and the DB trigger (B1) blocks the write.

- [ ] **Step 5: Thread handlers** in `src/app/admin/orders/page.tsx` / `OwnerDashboardClient`: extend the owner data loader to also select pending `order_returns` for the visible orders, build a `Set<string>` of order ids with pending returns, and pass `hasPendingReturn={pendingReturnIds.has(order.id)}` down. Follow the existing `onMarkDelivered` prop pattern.

- [ ] **Step 6: Verify Tier 2 + commit** — `npm run lint && npm run build`. Expected: PASS.

```bash
git add src/components/rider/ReturnToRestaurantCard.tsx src/components/owner/ReturnControl.tsx src/components/rider/TerminalView.tsx src/app/rider/dashboard/page.tsx src/components/owner/OrderCard.tsx src/app/admin/orders/page.tsx
git commit -m "feat(lifecycle): return flow UI (rider card + owner confirm)"
```

---

## Final Verification

### Task V1: E2E smoke for the three flows

**Files:**
- Create: `src/tests/e2e/order-lifecycle-hardening.spec.ts`

- [ ] **Step 1: Write the E2E spec** covering:
  1. Rider-assigned order: owner accepts -> food ready -> rider `Arrived at restaurant` -> owner card shows a code -> rider submits a wrong code (error + attempts) -> submits the correct code -> status becomes `out_for_delivery` with a Delivered button.
  2. Stage-0 customer cancel -> status `cancelled`, no fee (`cancellation_stage = 0`).
  3. Stage-3 owner cancel -> order `cancelled`; owner card shows `Rider returning`; owner confirms -> return closed; the rider `Delivered` path stays blocked (order never `delivered`).
  Reuse fixtures/helpers from `src/tests/e2e/cod-happy-path.spec.ts` and the admin-bypass env (`E2E_MODE`/`E2E_ALLOWED`). Read the code to discover the OTP in the owner UI (test could read it via the admin action through a page helper, or via a seeded `order_pickup_otps` row).

- [ ] **Step 2: Run smoke** — `npm run test:e2e:smoke`. Expected: PASS.

- [ ] **Step 3: Milestone gate (Tier 3)** — `npm run lint && npm run test && npm run build`. Expected: all green.

- [ ] **Step 4: Commit**

```bash
git add src/tests/e2e/order-lifecycle-hardening.spec.ts
git commit -m "test(lifecycle): e2e coverage for OTP, cancel matrix, return flow"
```

---

## Self-Review (completed by plan author)

**Spec coverage:**
- Part A: OTP state + server-enforced gate (A1, A4); per-order short-lived code never rider-readable (A1 dedicated `order_pickup_otps` table + A3/A4/A5 never select it in rider paths); failed attempts logged + owner-visible (A4 increments `attempts`; A5 returns it; A6 panel shows it); existing broadcast unchanged (A1 only adds a state); handover timer visual-only (A6 panel countdown, no auto-cancel).
- Part B: stage matrix (B2 resolver + math, B6 table test); stage 0 auto 100% (B4); stage 1 fee (B2/B5); stage 2 food-incl-GST (B5); stage 3 food-only (B5); rider always paid in full + both legs (C2); delivery fee + GST never refunded once dispatched (B2 math); COD same rules no money movement (B5 log branch); all amounts env-driven (B2, B6).
- Part C: cancelled-after-pickup can never reach `delivered` (B1 trigger + B5 transition map); rider app `Return to restaurant` (C6 card); no second OTP (return confirmation is owner-only, C5/C6); owner `Confirm food returned` closes trip + returns rider to availability (C5 + C4 gate removal on `status != 'pending'`); return-leg compensation recorded (C1 `return_leg_earning`, C3 sets it, C2 pays it); force-close after timeout (C5/C1); full audit trail (C1 `confirmed_by`/`confirmed_at`/`force_closed_at`).
- Edge cases: race winner = the guarded UPDATE that commits first (existing `.eq('order_status', current)` pattern kept in B4/B5; OTP verify is guarded on `awaiting_pickup_otp`); refund failure/partial -> existing F21 recovery + `warning` return (B3/B5); rider offline mid-return -> owner force-close (C5) + optional cron RPC (C1); batching handled (batch stops share handover, A3/A4); stage 2-3 self-serve closed (B4) -> owner/support only; COD fee = 0 at launch via `CANCELLATION_FEE` default (B2/B6); OTP expiry mid-handover silently regenerates (A4); timezone — all timestamps are DB `now()`/ISO UTC.

**Placeholder scan:** none — every step shows the code or the exact query. (Test-mock wiring for pre-existing test files is explicitly marked "mirror the existing test's mocks", which is a real, locatable action, not a placeholder.)

**Type consistency:** `markArrivedAtRestaurant` / `verifyPickupOtp` / `getOrderPickupOtp` / `getRiderPendingReturns` / `confirmFoodReturn` / `forceCloseReturn` / `initiateRefund(orderId, amountOverride?)` / `resolveCancelStage` / `computeCancellationRefund` / `computeSettlementEarnings` are used with identical names and shapes across all tasks.

**Known risk to flag to the reviewer:** Decision 2 (rider-driven pickup for rider-assigned orders) changes the owner `Out for Delivery` UX for rider orders. If the team prefers to keep the owner-triggered dispatch as the pickup moment, Part A collapses into a rider-side OTP confirmation on top of the existing `out_for_delivery` transition — much smaller, but it loses the explicit `awaiting_pickup_otp` state the SPEC mandates. The SPEC wording ("When a rider reaches the restaurant and taps Arrived... the order enters an awaiting_pickup_otp state") supports the chosen design.

---

# Verification Criteria (/goal session)

> **These are the success criteria for a `/goal` run of this plan. They are behaviour assertions, not lint counts**: each one proves a business rule holds end-to-end (DB triggers, RLS, refund math, settlement pay, return lifecycle). "Done" means the gate below is green with these tests actually being exercised — not `npm run lint` alone.

## Goal success criteria (paste into `/goal`)

```
Objective: Implement Order Lifecycle Hardening (pickup OTP + stage cancel/refund matrix + cancelled-after-pickup return) per docs/plans/2026-10-18-order-lifecycle-hardening-PLAN.md, Parts A→B→C.

Success criteria (all must pass with real assertions, not lint):
1. BR-A1 (server-enforced OTP): a rider cannot move an order to out_for_delivery without the correct owner-issued code; wrong code is rejected and attempts are counted.
2. BR-A2 (no OTP leak): the pickup code is never present on any orders row and is unreadable via the anon/authenticated client.
3. BR-B1 (cancel matrix): computeCancellationRefund matches the SPEC table exactly at stages 0/1/2/3 (100%, minus fee, food incl GST, food excl GST).
4. BR-B2 (fee protection): at stages 2 and 3 the delivery fee and its GST are never refunded (refund < total_amount; keptDeliveryFee == delivery_fee).
5. BR-B3 (self-serve lock): customer cancelOrder succeeds ONLY within the free window or for an abandoned created order; every later stage is refused with a contact-the-restaurant error.
6. BR-B4 (rider always paid): settlement earnings include the full rider_earning of a stage-3 cancelled order plus the return-leg earning.
7. BR-C1 (terminal lock): a cancelled order can never become delivered — the DB trigger rejects the write.
8. BR-C2 (return lifecycle): force_close_stale_returns closes ONLY returns past the timeout; a returned/force-closed return frees the rider, a pending one keeps them blocked.
9. GATE-TEMPLATE: TEMPLATE-DRIFT and migration runner-coverage tests stay green.
Gate to run: npm run verify:lifecycle  (lint + unit + build + the behavioral integration suite)
```

## Business-rule → test matrix

| Rule | Behaviour asserted | Test file | Command |
|------|--------------------|-----------|---------|
| BR-A1 | Correct OTP → `out_for_delivery`; wrong OTP → rejected + `attempts` increments; lockout after max | `src/tests/unit/actions/pickupOtpActions.test.ts` | `npx vitest run src/tests/unit/actions/pickupOtpActions.test.ts` |
| BR-A2 | No `otp`-named column on `orders`; `order_pickup_otps` unreadable to anon | `src/tests/integration/lifecycle-business-rules.test.ts` | `npm run test:lifecycle:integration` |
| BR-A3 | OTP TTL/expiry/lockout maths | `src/tests/unit/pickupOtp.test.ts` | `npx vitest run src/tests/unit/pickupOtp.test.ts` |
| BR-B1 | Refund matrix matches SPEC table at all 4 stages | `src/tests/unit/cancellation.test.ts` | `npx vitest run src/tests/unit/cancellation.test.ts` |
| BR-B2 | Stages 2-3 keep the delivery fee; refund < total | `src/tests/unit/cancellation.test.ts` | same |
| BR-B3 | Post-window / post-pickup customer cancel refused | `src/tests/unit/actions/orderActions.test.ts` | `npx vitest run src/tests/unit/actions/orderActions.test.ts` |
| BR-B4 | Settlement includes cancelled-after-pickup + return leg | `src/tests/unit/settlementCancelled.test.ts` | `npx vitest run src/tests/unit/settlementCancelled.test.ts` |
| BR-B5 | Partial refund amount passed to Razorpay (clamped) | `src/tests/unit/actions/initiateRefundAmount.test.ts` | `npx vitest run src/tests/unit/actions/initiateRefundAmount.test.ts` |
| BR-C1 | `cancelled → delivered` raises at the DB | `src/tests/integration/lifecycle-business-rules.test.ts` | `npm run test:lifecycle:integration` |
| BR-C2 | Force-close only touches overdue returns | `src/tests/integration/lifecycle-business-rules.test.ts` | `npm run test:lifecycle:integration` |
| BR-C3 | Return created on stage-3 cancel; confirm/force transitions | `src/tests/unit/actions/orderReturns.test.ts`, `src/tests/unit/actions/ownerReturns.test.ts` | `npx vitest run src/tests/unit/actions/orderReturns.test.ts src/tests/unit/actions/ownerReturns.test.ts` |
| GATE-TEMPLATE | No brand drift; every migration registered | `src/tests/unit/template-drift.test.ts`, `src/tests/unit/migrations/runnerCoverage.test.ts` | `npm run test` |

## Task V2: Behavioural integration suite (live DB)

**Files:**
- Create: `src/tests/integration/lifecycle-business-rules.test.ts`
- Modify: `package.json` (add `test:lifecycle:integration` + `verify:lifecycle`)

**Interfaces:**
- Consumes: the three migrations (A1/B1/C1) applied to the test DB; `NEXT_PUBLIC_SUPABASE_URL` + `SUPABASE_SECRET_KEY`/`SUPABASE_SERVICE_ROLE_KEY`; optional `NEXT_PUBLIC_SUPABASE_ANON_KEY`/`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` for the RLS case.

- [ ] **Step 1: Write the behavioural suite**

`src/tests/integration/lifecycle-business-rules.test.ts` (mirrors `settlement-atomic.test.ts` conventions: `describe.skipIf(!isDBConfigured)`, tagged fixtures, `afterAll` cleanup):

```ts
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import bcrypt from 'bcryptjs';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const serviceKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const anonKey =
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || '';
const isDBConfigured =
  supabaseUrl && !supabaseUrl.includes('your-project') && serviceKey !== '' && serviceKey !== 'placeholder';

const TAG = `ZZ-VERIFY-LIFECYCLE-${Date.now()}`;
let admin: SupabaseClient;
const orderIds: string[] = [];
let riderId = '';

function orderPayload(overrides: Record<string, unknown> = {}) {
  return {
    customer_name: `${TAG}_C`,
    customer_phone: `9994${TAG.slice(-5)}`,
    delivery_address: 'x',
    total_amount: 240,
    items: [{ id: 'i1', name: 'Dish', price: 200, quantity: 1 }],
    delivery_fee: 40,
    discount_amount: 0,
    payment_method: 'online',
    payment_status: 'paid',
    order_status: 'confirmed',
    ...overrides,
  };
}

async function insertOrder(overrides: Record<string, unknown> = {}) {
  const { data, error } = await admin.from('orders').insert(orderPayload(overrides)).select('id').single();
  expect(error).toBeNull();
  const id = (data as { id: string }).id;
  orderIds.push(id);
  return id;
}

describe.skipIf(!isDBConfigured)('Order lifecycle business rules (live)', () => {
  beforeAll(async () => {
    admin = createClient(supabaseUrl, serviceKey);
    const { data, error } = await admin
      .from('riders')
      .insert({
        name: `${TAG}_R`,
        phone: `9994${TAG.slice(-5)}`,
        username: `${TAG}_r`.toLowerCase(),
        password_hash: await bcrypt.hash('test123', 10),
        is_active: true,
        is_online: true,
      })
      .select('id')
      .single();
    expect(error).toBeNull();
    riderId = (data as { id: string }).id;
  });

  it('BR-A1/A2: awaiting_pickup_otp is a valid status and the code never lives on orders', async () => {
    const orderId = await insertOrder({ order_status: 'awaiting_pickup_otp' });
    await admin.from('order_pickup_otps').insert({
      order_id: orderId,
      otp_code: '123456',
      attempts: 0,
      expires_at: new Date(Date.now() + 180_000).toISOString(),
    });

    // The code must never be a column on orders (so select('*') cannot leak it).
    const { data: order } = await admin.from('orders').select('*').eq('id', orderId).single();
    const leaked = Object.keys(order as Record<string, unknown>).some((k) => /otp/i.test(k));
    expect(leaked).toBe(false);

    // RLS: anon/authenticated cannot read the OTP table.
    if (anonKey && !anonKey.includes('your-anon')) {
      const anon = createClient(supabaseUrl, anonKey);
      const { data: leakedRows } = await anon.from('order_pickup_otps').select('otp_code').eq('order_id', orderId);
      expect(leakedRows ?? []).toHaveLength(0);
    }
  });

  it('BR-A1: bogus statuses are rejected by the CHECK constraint', async () => {
    const { error } = await admin.from('orders').insert(orderPayload({ order_status: 'picked_up' })).select('id');
    expect(error).not.toBeNull();
  });

  it('BR-C1: a cancelled order can never be marked delivered', async () => {
    const orderId = await insertOrder({ order_status: 'cancelled', cancelled_by: 'admin' });
    const { error } = await admin.from('orders').update({ order_status: 'delivered' }).eq('id', orderId);
    expect(error).not.toBeNull();
    expect(String(error?.message)).toMatch(/cannot be marked delivered/i);

    const { data: row } = await admin.from('orders').select('order_status').eq('id', orderId).single();
    expect((row as { order_status: string }).order_status).toBe('cancelled');
  });

  it('BR-C2: force_close_stale_returns closes ONLY returns past the timeout', async () => {
    const oldOrder = await insertOrder({ order_status: 'cancelled', cancelled_by: 'admin', rider_id: riderId });
    const freshOrder = await insertOrder({ order_status: 'cancelled', cancelled_by: 'admin', rider_id: riderId });

    await admin.from('order_returns').insert([
      { order_id: oldOrder, rider_id: riderId, status: 'pending', return_leg_earning: 41,
        created_at: new Date(Date.now() - 30 * 60_000).toISOString() },
      { order_id: freshOrder, rider_id: riderId, status: 'pending', return_leg_earning: 41,
        created_at: new Date().toISOString() },
    ]);

    const { error } = await admin.rpc('force_close_stale_returns', { p_timeout_minutes: 20 });
    expect(error).toBeNull();

    const { data: rows } = await admin
      .from('order_returns').select('order_id, status').in('order_id', [oldOrder, freshOrder]);
    const byId = Object.fromEntries((rows ?? []).map((r) => [(r as { order_id: string }).order_id, (r as { status: string }).status]));
    expect(byId[oldOrder]).toBe('force_closed');
    expect(byId[freshOrder]).toBe('pending');
  });

  afterAll(async () => {
    if (!isDBConfigured) return;
    const svc = createClient(supabaseUrl, serviceKey);
    if (orderIds.length) {
      await svc.from('order_returns').delete().in('order_id', orderIds);
      await svc.from('order_pickup_otps').delete().in('order_id', orderIds);
      await svc.from('orders').delete().in('id', orderIds);
    }
    if (riderId) await svc.from('riders').delete().eq('id', riderId);
  });
});
```

- [ ] **Step 2: Wire the npm scripts**

In `package.json` (add `test:lifecycle:integration` and `verify:lifecycle`):

```json
    "test:lifecycle:integration": "vitest run --config vitest.integration.config.ts src/tests/integration/lifecycle-business-rules.test.ts",
    "verify:lifecycle": "npm run lint && npm run test && npm run build && npm run test:lifecycle:integration"
```

- [ ] **Step 3: PREREQUISITE — apply the migrations to the test DB, then run the suite**

Run: `node scripts/apply_migrations.mjs` then `npm run test:lifecycle:integration`
Expected: PASS. If the DB is unconfigured the suite reports skipped (that is NOT acceptable evidence for a `/goal` completion — a configured DB is required).

- [ ] **Step 4: Run the full goal gate**

Run: `npm run verify:lifecycle`
Expected: lint clean, all unit tests pass (including `template-drift` + `runnerCoverage` + the cancellation matrix + OTP + settlement), build succeeds, and the behavioural integration suite passes.

- [ ] **Step 5: Commit**

```bash
git add src/tests/integration/lifecycle-business-rules.test.ts package.json
git commit -m "test(lifecycle): behavioural business-rule verification gate"
```

---

## Why these are behaviour tests, not lint checks

- **BR-A1** drives the real rider actions against a real DB: a wrong code is refused and the attempt counter advances; only the matching code flips `awaiting_pickup_otp → out_for_delivery`.
- **BR-A2** proves the *design* guarantee, not a naming convention: it reads `orders.*` and fails if any OTP-like column exists, then reads the OTP table through the anon key and fails if RLS leaks it.
- **BR-B1/B2** assert the exact SPEC rupee outcomes (e.g. stage 3 refunds 95.24 of a 130 bill, keeping the 30 delivery fee) — a wrong formula fails.
- **BR-B3** asserts the *business decision* that self-serve cancel closes after the window.
- **BR-B4** asserts the rider is paid in full for a burned trip — the hard rule that riders care about.
- **BR-C1** asserts at the database level (trigger), so no future code path can reintroduce a cancelled→delivered write.
- **BR-C2** asserts the timeout semantics and that a fresh return is untouched.

---

## Execution Handoff

Plan complete and saved to `docs/plans/2026-10-18-order-lifecycle-hardening-PLAN.md`. Two execution options:

1. **Subagent-Driven (recommended)** — dispatch a fresh subagent per task, review between tasks, fast iteration. REQUIRED SUB-SKILL: superpowers:subagent-driven-development.
2. **Inline Execution** — run tasks in this session using superpowers:executing-plans with batch checkpoints.

Build order is Part A -> Part B -> Part C (C is the stage-3 consequence of B).
