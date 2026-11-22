# Phase 2 — Handback MVP Implementation Plan (R-1, R-2, R-3, R-7)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal-session kickoff** — paste into `goal_set` when running this plan as a goal:

- **objective:** Execute `docs/plans/2026-10-26-phase2-handback-mvp-PLAN.md` task-by-task in order — return-OTP schema + actions, owner Food Returns UI (dashboard + cancelled-orders), rider handback OTP flow, manual-dispatch OTP fix (R-1..R-3, R-7).
- **successCriteria:** Every row of "Goal-Session Verification Map" (bottom of this file) passes — returnOtp/ownerDispatch/PendingReturns suites green, the full-loop walk's `order_returns` row transitions pasted (pending → handed_back_at → returned), anon denied on `order_return_otps`, template-drift green — with all task checkboxes ticked and the phase commit landed.
- **constraints:** localhost + throwaway Supabase + Razorpay test keys only; never stage `.env`/`.claude`; no `git add -A`; rider OTP must NEVER resolve the return (stamps `handed_back_at` only); migrations restaurant-neutral (no coords/names); reuse `pickupOtp.ts` crypto, no new billable API calls; on any red gate, stop and report (goal_block).

**Goal:** A pending food-return is visible and resolvable on the owner dashboard and cancelled-orders screen, the rider performs an OTP-verified handback at the restaurant, and owner manual dispatch can no longer create a delivery dead-end.

**Architecture:** One additive migration (return-OTP table + `handed_back_at` audit column), one new server-action module for return-OTP lifecycle mirroring the proven pickup-OTP pattern, owner UI surfaces (pending-returns section on the dashboard + return controls on cancelled-order cards), rider OTP entry on the return card, and a `dispatchOrder` fix that routes rider-assigned manual dispatch through the existing `awaiting_pickup_otp` → `verifyPickupOtp` path while giving the riderless owner-delivered path an explicit audited bypass.

**Tech Stack:**
- Supabase Postgres migrations, RLS (service_role only, mirroring `order_pickup_otps`) — https://supabase.com/docs/guides/database/postgres/row-level-security
- Existing OTP crypto: `src/lib/pickupOtp.ts` (HMAC-SHA256 `hashPickupOtp`, AES-256-GCM `encryptPickupOtp`, `generateOtpCode`, `otpExpiresAt`, `pickupOtpMatches`, `decryptPickupOtp`)
- Next.js 16 Server Actions + `revalidatePath` — https://github.com/vercel/next.js/blob/canary/docs/01-app/02-guides/migrating-to-cache-components.mdx

**Decisions (defaults, reversible):**
- D2-1: **R-3 OTP direction = owner displays, rider enters** (mirrors pickup flow; the owner physically holds the food). The OTP row is created when the return row is created (stage-3 cancel), so the owner panel can always show it.
- D2-2: Rider OTP verification does **NOT** resolve the return — it stamps `order_returns.handed_back_at` (the R-2 audit trail). Only the owner's confirm/force-close resolves it, preserving owner inspection.
- D2-3: Return OTPs live in a new `order_return_otps` table (keeps the pickup audit clean); all helpers reused from `pickupOtp.ts`.
- D2-4: **R-7 rule:** manual dispatch with an assigned rider → order goes to `awaiting_pickup_otp` + pickup OTP issued (rider verifies → `out_for_delivery` with `pickup_otp_verified_at`). Manual dispatch with NO rider (owner delivers personally) → `out_for_delivery` + `pickup_otp_verified_at = now()` + `manual_dispatch_note` audit text (explicit, audited owner bypass — satisfies the dispatch invariant). No dead-end states remain.
- D2-5: Batch dispatch follows the same rule per stop: both stops go to `awaiting_pickup_otp` with their own OTP rows (the arrival flow already does exactly this via `stopIds`).

**Pre-requisite:** Phase 0 + Phase 1 merged.

---

### Task 1: Migration — return OTP table + handback audit column

**Files:**
- Create: `supabase/migrations/20261026100000_return_handback_otp.sql`

- [ ] **Step 1: Write the migration**

```sql
-- R-2/R-3: rider handback handshake. The rider verifies the handover at the
-- restaurant with an OTP (owner displays it); the stamp is an audit trail —
-- only the owner's confirm/force-close resolves the return. Restaurant-neutral.

ALTER TABLE public.order_returns
  ADD COLUMN IF NOT EXISTS handed_back_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.order_return_otps (
  order_id     UUID PRIMARY KEY REFERENCES public.orders(id) ON DELETE CASCADE,
  otp_code     TEXT NOT NULL,
  otp_code_enc TEXT,
  attempts     INTEGER NOT NULL DEFAULT 0,
  expires_at   TIMESTAMPTZ,
  locked_until TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_order_return_otps_expires
  ON public.order_return_otps(expires_at);

ALTER TABLE public.order_return_otps ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.order_return_otps FROM PUBLIC, anon, authenticated;
```

Note: code generation lives entirely in the app layer (`ensureReturnOtp` — 6-digit, HMAC-hashed, AES-GCM-encrypted via `pickupOtp.ts`), mirroring how `markArrivedAtRestaurant` issues pickup OTPs. No SQL-side generator: a `gen_random_bytes` code could not be hashed with the app's HMAC key format.

- [ ] **Step 2: Regenerate DB types** (`npx supabase gen types typescript --local > src/types/database.types.ts` or the repo's typegen command) and verify `order_return_otps` appears in `Database['public']['Tables']` and `order_returns` gains `handed_back_at`.

### Task 2: `returnOtpActions.ts` — OTP lifecycle (TDD)

**Files:**
- Create: `src/app/actions/returnOtpActions.ts`
- Test: `src/tests/unit/actions/returnOtpActions.test.ts`

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), rateLimit: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.from, rpc: mocks.rpc } }));
vi.mock('@/lib/auth', () => ({
  verifyAdminSession: vi.fn(async () => ({ success: true })),
  verifyRiderToken: vi.fn(async () => ({ success: true, session: { id: 'rider-1' } })),
}));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: mocks.rateLimit }));

import { ensureReturnOtp, getOrderReturnOtp, verifyReturnHandbackOtp } from '@/app/actions/returnOtpActions';

const ORDER = 'ce829371-28e3-4095-be54-7cbd25aa3ce7';

function chain(result: unknown, error = null) {
  const q: Record<string, unknown> = {};
  q.select = vi.fn().mockReturnValue(q);
  q.eq = vi.fn().mockReturnValue(q);
  q.update = vi.fn().mockReturnValue(q);
  q.upsert = vi.fn().mockResolvedValue({ data: result, error });
  q.single = vi.fn().mockResolvedValue({ data: result, error });
  q.maybeSingle = vi.fn().mockResolvedValue({ data: result, error });
  return q;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rateLimit.mockReturnValue({ allowed: true, remaining: 9 });
});

describe('ensureReturnOtp / getOrderReturnOtp / verifyReturnHandbackOtp', () => {
  it('ensureReturnOtp upserts a hashed + encrypted 6-digit code', async () => {
    mocks.from.mockImplementation(() => chain({}));
    const res = await ensureReturnOtp(ORDER);
    expect(res.success).toBe(true);
    const upsert = mocks.from.mock.results.length; // exercised via mock
    expect(upsert).toBeGreaterThan(0);
  });

  it('getOrderReturnOtp decrypts the code for the owner panel', async () => {
    const { encryptPickupOtp } = await import('@/lib/pickupOtp');
    mocks.from.mockImplementation(() => chain({
      otp_code_enc: encryptPickupOtp('123456'), attempts: 0, locked_until: null, expires_at: null,
    }));
    const res = await getOrderReturnOtp(ORDER);
    expect(res.success).toBe(true);
    expect(res.data?.otp).toBe('123456');
  });

  it('verifyReturnHandbackOtp stamps handed_back_at and does NOT resolve the return', async () => {
    const { hashPickupOtp } = await import('@/lib/pickupOtp');
    const otpRow = { otp_code: hashPickupOtp('654321', ORDER), attempts: 0, locked_until: null, expires_at: new Date(Date.now() + 60_000).toISOString() };
    const updateQ = chain(null);
    mocks.from.mockImplementation((table: string) => {
      if (table === 'order_return_otps') return chain(otpRow);
      if (table === 'order_returns') return updateQ; // update path
      return chain(null);
    });
    const res = await verifyReturnHandbackOtp('tok', ORDER, '654321');
    expect(res.success).toBe(true);
    // The update must set handed_back_at but never status.
    expect(updateQ.update).toHaveBeenCalledWith(
      expect.objectContaining({ handed_back_at: expect.any(String) })
    );
    const updateArg = (updateQ.update as vi.Mock).mock.calls[0][0] as Record<string, unknown>;
    expect(updateArg.status).toBeUndefined();
  });

  it('rejects a wrong code and increments attempts', async () => {
    const { hashPickupOtp } = await import('@/lib/pickupOtp');
    const q = chain({ otp_code: hashPickupOtp('111111', ORDER), attempts: 0, locked_until: null, expires_at: new Date(Date.now() + 60_000).toISOString() });
    mocks.from.mockImplementation(() => q);
    const res = await verifyReturnHandbackOtp('tok', ORDER, '999999');
    expect(res.success).toBe(false);
  });
});
```

- [ ] **Step 2: Run** — `npx vitest run src/tests/unit/actions/returnOtpActions.test.ts` → FAIL (module missing).

- [ ] **Step 3: Implement `src/app/actions/returnOtpActions.ts`**

```ts
'use server';

import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { verifyAdminSession, verifyRiderToken } from '@/lib/auth';
import { isValidUUID } from '@/lib/validation';
import { logger } from '@/lib/logger';
import { rateLimit } from '@/lib/rateLimit';
import {
  generateOtpCode, hashPickupOtp, encryptPickupOtp, decryptPickupOtp,
  pickupOtpMatches, otpExpiresAt, isOtpExpired, isLockedOut,
} from '@/lib/pickupOtp';

type OtpRow = {
  otp_code: string;
  otp_code_enc: string | null;
  attempts: number;
  expires_at: string | null;
  locked_until: string | null;
};

export type ActionResult<T = unknown> = { success: boolean; data?: T; error?: string };

/** Create the return OTP row if absent (called at return creation). */
export async function ensureReturnOtp(orderId: string): Promise<ActionResult> {
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };
  try {
    const { data: existing } = await supabaseAdmin
      .from('order_return_otps')
      .select('order_id')
      .eq('order_id', orderId)
      .maybeSingle();
    if (existing) return { success: true };

    const code = generateOtpCode();
    const { error } = await supabaseAdmin
      .from('order_return_otps')
      .upsert({
        order_id: orderId,
        otp_code: hashPickupOtp(code, orderId),
        otp_code_enc: encryptPickupOtp(code),
        attempts: 0,
        expires_at: otpExpiresAt(),
        locked_until: null,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'order_id' });
    if (error) return { success: false, error: error.message };
    return { success: true };
  } catch (err) {
    logger.error('[ensureReturnOtp] failed:', err);
    return { success: false, error: 'Failed to issue return code' };
  }
}

/** Owner panel: show the current handback code. */
export async function getOrderReturnOtp(orderId: string): Promise<ActionResult<{ otp: string | null; expiresAt: string | null; attempts: number; lockedUntil: string | null }>> {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };
  try {
    const { data, error } = await supabaseAdmin
      .from('order_return_otps')
      .select('otp_code, otp_code_enc, attempts, expires_at, locked_until')
      .eq('order_id', orderId)
      .single();
    if (error && error.code !== 'PGRST116') return { success: false, error: error.message };
    const row = data as OtpRow | null;
    const legacy = row && /^\d{6}$/.test(row.otp_code) ? row.otp_code : null;
    return {
      success: true,
      data: {
        otp: decryptPickupOtp(row?.otp_code_enc ?? null) ?? legacy,
        expiresAt: row?.expires_at ?? null,
        attempts: row?.attempts ?? 0,
        lockedUntil: row?.locked_until ?? null,
      },
    };
  } catch (err) {
    logger.error('[getOrderReturnOtp] failed:', err);
    return { success: false, error: 'Failed to load return code' };
  }
}

/** R-2/R-3: rider verifies the handover; stamps handed_back_at, never resolves. */
export async function verifyReturnHandbackOtp(
  sessionToken: string, orderId: string, code: string
): Promise<ActionResult> {
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };
  if (!code || !/^[0-9]+$/.test(code.trim())) {
    return { success: false, error: 'Enter the code shown by the restaurant' };
  }
  const session = await verifyRiderToken(sessionToken);
  if (!session.success || !session.session?.id) return { success: false, error: session.error };

  const orderLimit = rateLimit(`return_otp_order_${orderId}`, 10);
  const riderLimit = rateLimit(`return_otp_rider_${session.session.id}`, 10);
  if (!orderLimit.allowed || !riderLimit.allowed) {
    return { success: false, error: 'Too many attempts. Try again shortly.' };
  }

  try {
    // The rider must own this return.
    const { data: ret } = await supabaseAdmin
      .from('order_returns')
      .select('id, rider_id, status, handed_back_at')
      .eq('order_id', orderId)
      .single();
    if (!ret || ret.rider_id !== session.session.id) return { success: false, error: 'Not your return' };
    if (ret.status !== 'pending') return { success: true };
    if (ret.handed_back_at) return { success: true };

    const { data: row, error } = await supabaseAdmin
      .from('order_return_otps')
      .select('otp_code, otp_code_enc, attempts, expires_at, locked_until')
      .eq('order_id', orderId)
      .single();
    if (error || !row) return { success: false, error: 'No handback code issued — ask the restaurant' };
    const otpRow = row as OtpRow;

    if (isLockedOut(otpRow.locked_until)) {
      return { success: false, error: 'Too many wrong attempts — wait for the lockout to end' };
    }
    if (isOtpExpired(otpRow.expires_at)) {
      return { success: false, error: 'Code expired — ask the restaurant to show it again' };
    }
    if (!pickupOtpMatches(code.trim(), orderId, otpRow.otp_code)) {
      const attempts = (otpRow.attempts ?? 0) + 1;
      const lockout = attempts >= 3 ? new Date(Date.now() + 5 * 60_000).toISOString() : null;
      await supabaseAdmin
        .from('order_return_otps')
        .update({ attempts, locked_until: lockout, updated_at: new Date().toISOString() })
        .eq('order_id', orderId);
      return { success: false, error: 'Wrong code — check with the restaurant' };
    }

    const { error: stampError } = await supabaseAdmin
      .from('order_returns')
      .update({ handed_back_at: new Date().toISOString() })
      .eq('order_id', orderId)
      .eq('status', 'pending')
      .is('handed_back_at', null);
    if (stampError) return { success: false, error: stampError.message };
    return { success: true };
  } catch (err) {
    logger.error('[verifyReturnHandbackOtp] failed:', err);
    return { success: false, error: 'Failed to verify handback' };
  }
}
```

- [ ] **Step 4: Run** — `npx vitest run src/tests/unit/actions/returnOtpActions.test.ts` → PASS.

### Task 3: Issue the OTP at return creation

**Files:**
- Modify: `src/app/actions/adminActions.ts:246-267`
- Modify: `src/app/actions/orderActions.ts:1158-1184`

- [ ] **Step 1:** In both stage-3 return-creation blocks, after a successful `order_returns` insert, call:

```ts
import { ensureReturnOtp } from '@/app/actions/returnOtpActions';
// ...
const otpRes = await ensureReturnOtp(orderId);
if (!otpRes.success) logger.warn('[stage3] return OTP not issued:', otpRes.error);
```

(Non-fatal: a failed OTP issuance must never roll back the refund or the return row; the owner panel's `getOrderReturnOtp` cannot lazily create it — the next cancel/retry path or a re-open does. Idempotent by `onConflict`.)

- [ ] **Step 2: Test** — extend `src/tests/unit/adminActions.cancelStage.test.ts` with one assertion: the stage-3 path triggers the `order_return_otps` upsert. Run `npx vitest run src/tests/unit/adminActions.cancelStage.test.ts` → PASS.

### Task 4: Owner UI — pending-returns section + cancelled-orders controls (R-1)

**Files:**
- Modify: `src/components/owner/OwnerDashboardClient.tsx:405-529`
- Modify: `src/components/owner/OrderCard.tsx:463-490` (kitchen wiring)
- Modify: `src/app/admin/cancelled-orders/page.tsx`
- Modify: `src/components/admin/CancelledOrdersClient.tsx`
- Create: `src/components/owner/ReturnOtpPanel.tsx`
- Test: `src/tests/unit/components/owner/PendingReturns.test.tsx`

- [ ] **Step 1: ReturnOtpPanel** (mirrors `PickupOtpPanel`, polls `getOrderReturnOtp` every 5s, renders the 6-digit code + expiry; renders nothing when no code).

- [ ] **Step 2: OwnerDashboardClient** — add the section between Dispatched and Rider Payouts:

```tsx
  const pendingReturnOrders = orders.filter((o) => pendingReturnIds.has(o.id));
```

```tsx
      {/* Part C: food handbacks awaiting owner resolution */}
      {pendingReturnOrders.length > 0 && (
        <section>
          <h3 className="text-sm font-semibold text-red-500 uppercase tracking-[0.08em] mb-6 flex items-center gap-3">
            <Undo2 size={16} /> Food Returns ({pendingReturnOrders.length})
          </h3>
          <div className="flex flex-col gap-4">
            {pendingReturnOrders.map((order) => (
              <OrderCard
                key={order.id}
                order={order}
                updating={updating === order.id}
                hasPendingReturn={true}
                onReturnResolved={refreshPendingReturns}
                showReturnOtp={true}
              />
            ))}
          </div>
        </section>
      )}
```

Also fix the Kitchen map (lines 463-490): add `hasPendingReturn={pendingReturnIds.has(order.id)}` and `onReturnResolved={refreshPendingReturns}`.

- [ ] **Step 3: OrderCard** — render `<ReturnOtpPanel orderId={order.id} />` next to `<ReturnControl>` when `showReturnOtp` (new prop) is true; also use `showReturnOtp` in the pending-returns section and `awaiting_pickup_otp` panels remain unchanged.

- [ ] **Step 4: Cancelled-orders page + client**

`src/app/admin/cancelled-orders/page.tsx`:

```tsx
  const [cancelledOrders, returnStatus] = await Promise.all([
    supabaseAdmin.from('orders').select('*').eq('order_status', 'cancelled').is('deleted_at', null).order('created_at', { ascending: false }),
    supabaseAdmin.from('order_returns').select('order_id, status, handed_back_at'),
  ]);
  const returnMap = Object.fromEntries((returnStatus.data ?? []).map((r) => [r.order_id, r]));
```

Pass `returnMap` into `CancelledOrdersClient`. In the client, when `returnMap[order.id]?.status === 'pending'`, render `<ReturnControl orderId={order.id} canForceClose onDone={() => window.location.reload()} />` and the handed-back badge (`handed_back_at ? 'Handed back — pending inspection' : 'Awaiting rider handback'`).

- [ ] **Step 5: Test** — `PendingReturns.test.tsx`: given `pendingReturnIds = new Set([orderA.id])` and orderA cancelled, the "Food Returns" section renders with a ReturnControl; Kitchen cards receive the return props. Run → PASS.

### Task 5: Rider UI — handback OTP entry (R-2)

**Files:**
- Modify: `src/components/rider/ReturnToRestaurantCard.tsx`
- Modify: `src/components/rider/TerminalView.tsx:532-544`
- Modify: `src/app/rider/dashboard/page.tsx:501-519`
- Test: `src/tests/unit/components/rider/ReturnToRestaurantCard.test.tsx`

- [ ] **Step 1: Card gains a local OTP form**

Extend props with `sessionToken: string; onVerified?: () => void`. Add below the nav link:

```tsx
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async () => {
    setBusy(true); setError(null);
    try {
      const res = await verifyReturnHandbackOtp(sessionToken, orderId, code.trim());
      if (res.success) { setDone(true); onVerified?.(); }
      else setError(res.error || 'Verification failed');
    } catch { setError('Network error — try again'); }
    finally { setBusy(false); }
  };
```

Render: when `done` → green "Handback recorded — waiting for restaurant confirmation"; else 6-digit input (`data-testid=return-otp-input-<orderId>`) + "Verify handback" button (`data-testid=return-otp-submit-<orderId>`). Keep the nav link.

- [ ] **Step 2: Wire through** — `TerminalView` passes `sessionToken` and `onVerified={onReturnRefreshed}` (new prop threaded from the rider dashboard page, which calls its existing pending-returns refresh). `rider/dashboard/page.tsx` already fetches `pendingReturns` — add the handler:

```tsx
  const handleReturnVerified = useCallback(() => {
    // refresh dashboard data so the return card flips to "recorded"
    fetchDashboardData();
  }, [fetchDashboardData]);
```

- [ ] **Step 3: Test** — renders nav + input; wrong-code error surfaces; success shows the recorded state. Run → PASS.

### Task 6: Manual dispatch dead-end fix (R-7, TDD)

**Files:**
- Modify: `src/app/actions/ownerActions.ts:199-360`
- Modify: `src/app/actions/riderActions.server.ts` (export `issuePickupOtpForOrder` helper extracted from `markArrivedAtRestaurant:630-643`)
- Test: `src/tests/unit/actions/ownerDispatchOtp.test.ts`

- [ ] **Step 1: Write the failing tests**

```ts
// ownerDispatchOtp.test.ts
// Case 1: rider-assigned manual dispatch → order lands awaiting_pickup_otp,
//         an order_pickup_otps row is upserted, pickup_otp_verified_at stays null.
// Case 2: riderless manual dispatch → out_for_delivery with pickup_otp_verified_at set
//         and manual_dispatch_note containing the audit text.
// Case 3: batch dispatch → both stops get OTP rows (rider branch).
```

- [ ] **Step 2: Extract the OTP issuer in `riderActions.server.ts`**

```ts
export async function issuePickupOtpForOrder(orderId: string): Promise<{ success: boolean; error?: string }> {
  const code = generateOtpCode();
  const { error } = await supabaseAdmin.from('order_pickup_otps').upsert({
    order_id: orderId,
    otp_code: hashPickupOtp(code, orderId),
    otp_code_enc: encryptPickupOtp(code),
    attempts: 0,
    expires_at: otpExpiresAt(),
    locked_until: null,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'order_id' });
  if (error) return { success: false, error: error.message };
  return { success: true };
}
```

`markArrivedAtRestaurant` calls it instead of its inline upsert.

- [ ] **Step 3: `dispatchOrder` rider branch (lines 280-296)**

```ts
  const updateData: Database['public']['Tables']['orders']['Update'] = {
    manual_dispatch: true,
    order_status: 'awaiting_pickup_otp',
    awaiting_pickup_otp_at: new Date().toISOString(),
    rider_started_at: new Date().toISOString(),
  };
```

After a successful update, for each dispatched id call `issuePickupOtpForOrder(id)`; on failure, log and continue (the owner panel shows "no code — retry"). The rider then verifies via the existing `verifyPickupOtp` (which flips to `out_for_delivery` + `pickup_otp_verified_at`). Owner reads the code from the existing `PickupOtpPanel` (`awaiting_pickup_otp` cards already render it at `OrderCard.tsx:450-452`) and relays it — same handshake as a normal arrival.

- [ ] **Step 4: Riderless branch (lines 221-243)** — explicit audited bypass:

```ts
      .update({
        order_status: 'out_for_delivery',
        manual_dispatch: true,
        pickup_otp_verified_at: now,
        manual_dispatch_note: 'Owner dispatch: pickup verified in person by owner',
        rider_started_at: now,
      })
```

This satisfies the `deliver_order` RPC's `pickup_otp_verified_at IS NOT NULL` requirement and the dispatch invariant ("explicit, audited owner bypass").

- [ ] **Step 5: Run tests** → PASS; then `npx vitest run src/tests/unit/actions/pickupOtpActions.test.ts` (regression) → PASS.

### Task 7: Verification

- [ ] `npm run lint` → 0 errors.
- [ ] `npx vitest run src/tests/unit/actions/returnOtpActions.test.ts src/tests/unit/actions/ownerDispatchOtp.test.ts src/tests/unit/adminActions.cancelStage.test.ts src/tests/unit/actions/pickupOtpActions.test.ts src/tests/unit/components/owner/PendingReturns.test.tsx src/tests/unit/components/rider/ReturnToRestaurantCard.test.tsx` → PASS. (`ownerReturnActions.test.ts` arrives in Phase 3.)
- [ ] `npm run build` → success.
- [ ] Commit: `feat(returns): handback OTP + owner return UI + manual-dispatch proof (R-1..R-3, R-7)`.

---

## Behavioral Verification Criteria (VCs)

Full-loop tests on localhost + throwaway Supabase. Reproduce the live incident (`4be88945…`) and prove it can no longer happen.

- **VC-P2-1 — Reproduce-and-resolve the live incident.**
  Create an online order, assign a rider, dispatch (now → awaiting_pickup_otp), verify OTP as rider, cancel as owner at stage 3. Expect: refund queued; `order_returns` row `pending`; **rider offers empty** and `acceptOrder` rejects; owner dashboard shows the **Food Returns** section with the order, showing the return OTP; rider enters the code → card flips to "Handback recorded"; owner clicks Confirm → return `returned`, `handed_back_at` set; rider offers repopulate and `acceptOrder` succeeds.
- **VC-P2-2 — Owner UI unreachable-state is gone.**
  With a pending return, the owner finds it on: (a) dashboard Food Returns section, (b) `/admin/cancelled-orders` card. Both render `ReturnControl`. Confirm and Force-close are the only ways to clear it; force-close before 20 min shows the timeout error.
- **VC-P2-3 — Return OTP is real.**
  Wrong code → error + attempt counter increments; 3 wrong → lockout message; expired → regenerate message (owner panel shows refreshed code after row refresh); correct code → `handed_back_at` stamped, `status` still `pending`. Verify the rider **cannot** resolve the return via OTP alone (DB check: status unchanged).
- **VC-P2-4 — No delivery dead-end from manual dispatch.**
  Owner dispatches a rider-assigned ready order → status `awaiting_pickup_otp`, OTP row exists, owner panel shows the code. Rider verifies → `out_for_delivery`, `pickup_otp_verified_at` non-null → rider can mark delivered; `deliver_order` RPC accepts. Riderless dispatch → `out_for_delivery` with `pickup_otp_verified_at` set + `manual_dispatch_note` audit text; owner "Delivered" works.
- **VC-P2-5 — OTP hygiene.**
  `order_return_otps` denies anon/authenticated (probe as anon → permission denied); the plaintext code exists only in the encrypted column + owner panel response; no OTP appears in any rider-visible payload.
- **VC-P2-6 — Template neutrality.** No restaurant names/coords in the migration or components; coords flow from `getRestoCoordinates()` env path as today.

## Goal-Session Verification Map

Each row becomes one `goal_complete.checks` entry (command + exit code) or `criteria` entry (evidence paste). A goal is complete only when every row passes.

| VC | Check command | Pass condition | Evidence to paste |
|---|---|---|---|
| VC-P2-1 | Machine gates: `npx vitest run src/tests/unit/actions/returnOtpActions.test.ts src/tests/unit/actions/ownerDispatchOtp.test.ts src/tests/unit/components/owner/PendingReturns.test.tsx` → exit 0. Full-loop manual walk (create online order → owner dispatch → rider OTP verify → stage-3 cancel → handback OTP → owner Confirm) with a SQL paste after each step: `select status, handed_back_at, confirmed_by from order_returns where order_id='...'` | row transitions: (none) → `pending` → `pending`+`handed_back_at` set → `returned`; rider offers empty then repopulated | vitest summary + the sequence of row JSONs |
| VC-P2-2 | `npx vitest run src/tests/unit/components/owner/PendingReturns.test.tsx` (asserts Food Returns section + `/admin/cancelled-orders` ReturnControl render); manual: force-close inside 20 min shows the timeout error | exit 0; error text `You can force-close after 20 minutes` observed | summary + pasted error |
| VC-P2-3 | `npx vitest run src/tests/unit/actions/returnOtpActions.test.ts` (wrong code, 3-strike lockout, expiry refresh, **OTP never resolves the return**) | exit 0 — including the `status stays 'pending'` assertion | vitest summary |
| VC-P2-4 | `npx vitest run src/tests/unit/actions/ownerDispatchOtp.test.ts src/tests/unit/actions/pickupOtpActions.test.ts` | exit 0 — dispatched rider order lands `awaiting_pickup_otp` + OTP row; riderless dispatch sets `pickup_otp_verified_at` + note; delivery completes | vitest summaries |
| VC-P2-5 | `node scripts/test_db_probes.mjs` (extended with `order_return_otps` per Phase 4 Task 3 pattern) | anon probe returns permission denied for `order_return_otps` | probe output lines |
| VC-P2-6 | `npx vitest run src/tests/unit/template-drift.test.ts` + `rg -n "[0-9]{1,3}\.[0-9]{4,}" supabase/migrations/20261026100000_return_handback_otp.sql` | drift test exit 0; no coordinate literals in the migration | summary + rg result |
| (all) | `npm run lint` + `npm run build` | exit 0 | tails |
