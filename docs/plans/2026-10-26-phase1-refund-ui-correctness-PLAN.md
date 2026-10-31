# Phase 1 — Refund UI Correctness Implementation Plan (V-2…V-5, R-9)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal-session kickoff** — paste into `goal_set` when running this plan as a goal:

- **objective:** Execute `docs/plans/2026-10-26-phase1-refund-ui-correctness-PLAN.md` task-by-task in order — COD-honest refund UI, on-demand preview, `orders.refunded_amount` persistence, BUG-10 doc rewrite, E2E spec fix (V-2..V-5, R-9).
- **successCriteria:** Every row of "Goal-Session Verification Map" (bottom of this file) passes — targeted vitest suites green, COD shows no refund copy while `cancellation_refund_amount` stays >0 (E2E), live partial-refund sweep shows exact ₹ figures, `rg providerMaxRefundablePaise docs src` clean — with all task checkboxes ticked and the phase commit landed.
- **constraints:** localhost + throwaway Supabase + Razorpay test keys only; never stage `.env`/`.claude`; no `git add -A`; do NOT zero COD `cancellation_refund_amount` (E2E asserts it); no new billable external API calls; server actions return `{ success, data?, error? }`; on any red gate, stop and report (goal_block).

**Goal:** Refund copy is honest for every payment method (COD shows no refund), the preview is fresh when the confirm panel opens, per-poll tax queries are eliminated, and the actually-provider-refunded amount is persisted and displayed.

**Architecture:** Move the cancel preview out of the 10s tracking poll into a dedicated `getCancelPreview` server action (fetched once on page load and again on panel open). Gate every refund display on `payment_method === 'online'`. Add an `orders.refunded_amount` column written from the provider's `amount_refunded` on every refund resolution, and render "₹X of ₹Y refunded" partial copy from it.

**Tech Stack:**
- Next.js 16.3.8 Server Actions, `revalidatePath` — https://github.com/vercel/next.js/blob/canary/docs/01-app/02-guides/migrating-to-cache-components.mdx
- Razorpay Node SDK refunds — https://github.com/razorpay/razorpay-node/blob/master/documents/refund.md (`payments.refund(id, {amount, speed, notes, receipt})`, `payments.fetch`)
- Supabase Postgres migrations + RLS — https://supabase.com/docs/guides/database/postgres/row-level-security

**Decisions (defaults, reversible):**
- D1-1: **Do NOT zero** the COD `cancellation_refund_amount` — it is an audit value and E2E `cod-cancel-window.spec.ts:164` asserts it is > 0. Gate the **UI**, not the data.
- D1-2: Online-gate means `payment_method === 'online'`. A null/unknown payment method shows no refund copy (fail-closed); the `refundPendingNotice` (payment_status-driven) stays payment-method-agnostic because COD can never enter `requires_refund`.
- D1-3: Preview lifecycle = fetch once on page load (pre-panel copy preserved) + refetch when the cancel panel opens (V-3 freshness) + never on the 10s poll (V-5 cost).
- D1-4: `orders.refunded_amount NUMERIC(12,2)` stores the provider's lifetime `amount_refunded` **in rupees** on every successful/partial resolution. It is the single source for "exact amount" copy.
- D1-5: Skip the tax-config query entirely when `restaurant_id` is null (replaces the `?? ''` empty-tenant query).

**Pre-requisite:** Phase 0 merged (build green, commits clean).

---

### Task 1: Extract `getCancelPreview` server action with COD gate (TDD)

**Files:**
- Modify: `src/app/actions/trackActions.ts`
- Test: `src/tests/unit/actions/trackActions.cancelPreview.test.ts` (rewrite)

- [ ] **Step 1: Rewrite the test file for the new action contract**

Replace `src/tests/unit/actions/trackActions.cancelPreview.test.ts` with:

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rateLimit: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.from },
}));

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: vi.fn(async () => ({
    success: true,
    session: { phone: '', orderIds: ['ce829371-28e3-4095-be54-7cbd25aa3ce7'], phoneVerified: false },
  })),
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: mocks.rateLimit,
}));

import { getCancelPreview } from '@/app/actions/trackActions';

const ORDER_ID = 'ce829371-28e3-4095-be54-7cbd25aa3ce7';
const TENANT_ID = '03726470-8ba5-452a-9857-736466f77c99';

function chain(result: unknown) {
  const q: Record<string, unknown> = {};
  q.select = vi.fn().mockReturnValue(q);
  q.eq = vi.fn().mockReturnValue(q);
  q.single = vi.fn().mockResolvedValue({ data: result, error: null });
  q.maybeSingle = vi.fn().mockResolvedValue({ data: result, error: null });
  return q;
}

function stubDb(orderOverrides: Record<string, unknown> = {}) {
  const order = {
    id: ORDER_ID,
    items: [{ name: 'Thali', quantity: 1, price: 500 }],
    total_amount: 545,
    payment_method: 'online',
    payment_status: 'paid',
    order_status: 'preparing',
    created_at: new Date(Date.now() - 10 * 60_000).toISOString(),
    rider_id: 'rider-1',
    delivery_fee: 45,
    discount_amount: 0,
    restaurant_id: TENANT_ID,
    ...orderOverrides,
  };
  const profile = { tax_enabled: true, gst_rate: 5 };

  mocks.from.mockImplementation((table: string) => {
    if (table === 'orders') return chain(order);
    if (table === 'restaurant_profile') return chain(profile);
    return chain(null);
  });
}

describe('getCancelPreview', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.rateLimit.mockReturnValue({ allowed: true, remaining: 9 });
  });

  it('returns the exact stage-2 refund, retained delivery fee, and food GST', async () => {
    stubDb();
    const res = await getCancelPreview(ORDER_ID);
    expect(res.success).toBe(true);
    if (!res.success) return;
    expect(res.data).toEqual({
      stage: 2,
      refundAmount: 500,
      keptDeliveryFee: 45,
      foodGst: 23.81,
      totalAmount: 545,
    });
  });

  it('returns a stage-3 preview that retains delivery fee and food GST', async () => {
    stubDb({ order_status: 'out_for_delivery' });
    const res = await getCancelPreview(ORDER_ID);
    expect(res.success).toBe(true);
    if (!res.success) return;
    expect(res.data).toEqual({
      stage: 3,
      refundAmount: 476.19,
      keptDeliveryFee: 45,
      foodGst: 23.81,
      totalAmount: 545,
    });
  });

  it('returns null preview for a COD order — no refund exists', async () => {
    stubDb({ payment_method: 'cod' });
    const res = await getCancelPreview(ORDER_ID);
    expect(res.success).toBe(true);
    if (!res.success) return;
    expect(res.data).toBeNull();
  });

  it('skips the tax query when the order has no restaurant_id', async () => {
    stubDb({ restaurant_id: null });
    const res = await getCancelPreview(ORDER_ID);
    expect(res.success).toBe(true);
    const profileCalls = mocks.from.mock.calls.filter((t: string) => t === 'restaurant_profile');
    expect(profileCalls.length).toBe(0);
  });

  it('returns not_found for an order outside the session', async () => {
    const { verifyCustomerSession } = await import('@/lib/auth');
    vi.mocked(verifyCustomerSession).mockResolvedValueOnce({
      success: true,
      session: { phone: '', orderIds: [], phoneVerified: false },
    } as never);
    const res = await getCancelPreview(ORDER_ID);
    expect(res.success).toBe(false);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run src/tests/unit/actions/trackActions.cancelPreview.test.ts`
Expected: FAIL — `getCancelPreview is not exported`.

- [ ] **Step 3: Implement in `trackActions.ts`**

Change `buildCancelPreview` (lines 70-120) to accept the gate and skip the empty-tenant query:

```ts
async function buildCancelPreview(
  order: OrderRecord,
  nowIso: string
): Promise<CancelRefundPreview | null> {
  if (!CANCELLABLE_STATUSES.includes(order.order_status ?? '')) return null;
  if (order.payment_method !== 'online') return null;

  const nowMs = new Date(nowIso).getTime();
  const stage = resolveCancelStage(
    {
      orderStatus: order.order_status,
      riderId: order.rider_id ?? null,
      createdAt: order.created_at ?? null,
    },
    Number.isFinite(nowMs) ? nowMs : Date.now()
  );

  let taxEnabled = false;
  let gstRate = 0;
  if (stage >= 2 && order.restaurant_id) {
    const { data: profile } = await supabaseAdmin
      .from('restaurant_profile')
      .select('tax_enabled, gst_rate')
      .eq('restaurant_id', order.restaurant_id)
      .maybeSingle();
    taxEnabled = Boolean((profile as { tax_enabled?: boolean | null } | null)?.tax_enabled);
    gstRate = Number((profile as { gst_rate?: number | null } | null)?.gst_rate ?? 0);
  }

  const itemsSubtotal = (order.items ?? []).reduce(
    (sum, item) => sum + Number(item?.price ?? 0) * Number(item?.quantity ?? 0),
    0
  );

  const refund = computeCancellationRefund({
    stage,
    itemsSubtotal,
    discountAmount: Number(order.discount_amount ?? 0),
    deliveryFee: Number(order.delivery_fee ?? 0),
    totalAmount: Number(order.total_amount ?? 0),
    taxEnabled,
    gstRate,
  });

  return {
    stage,
    refundAmount: refund.refundAmount,
    keptDeliveryFee: refund.keptDeliveryFee,
    foodGst: refund.foodGst,
    totalAmount: Number(order.total_amount ?? 0),
  };
}
```

Add the exported action after it:

```ts
export type CancelPreviewResult =
  | { success: true; data: CancelRefundPreview | null }
  | { success: false; error: string };

/** V-3/V-5: preview fetched on demand (page load + panel open), never per poll. */
export async function getCancelPreview(orderId: string): Promise<CancelPreviewResult> {
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };

  const auth = await verifyCustomerSession();
  if (!auth.success || !auth.session || !(auth.session.orderIds ?? []).includes(orderId)) {
    return { success: false, error: 'Order not found' };
  }

  const limitResult = rateLimit(`cancel_preview_${await clientKey()}_${orderId}`, LEGACY_READ_LIMIT);
  if (!limitResult.allowed) return { success: false, error: 'Too many requests' };

  try {
    const { data: orderRow, error } = await supabaseAdmin
      .from('orders')
      .select('id, items, total_amount, payment_method, payment_status, order_status, rider_id, created_at, delivery_fee, discount_amount, restaurant_id')
      .eq('id', orderId)
      .single();
    if (error || !orderRow) return { success: false, error: 'Order not found' };

    const preview = await buildCancelPreview(toOrderRecord(orderRow as OrderRow), new Date().toISOString());
    return { success: true, data: preview };
  } catch (err) {
    logger.error('[getCancelPreview] failed:', err);
    return { success: false, error: 'Failed to load cancel preview' };
  }
}
```

Then **remove** the per-poll computation: in `getOrderTrackingData`, delete the `cancelPreview` field from `OrderTrackingDataResult` (both the type at lines 278-292 and the return at line 366).

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/tests/unit/actions/trackActions.cancelPreview.test.ts`
Expected: PASS (5 tests).

### Task 2: Wire the page to on-demand preview + payment-method prop

**Files:**
- Modify: `src/app/track/order/[id]/page.tsx`

- [ ] **Step 1: Import the new action**

```tsx
import { getOrderTrackingData, getCancelPreview, type RiderLocationResult } from '@/app/actions/trackActions';
```

- [ ] **Step 2: Replace poll-time preview with mount fetch + panel-open refresh**

Remove `setCancelPreview(result.cancelPreview ?? null)` from BOTH `fetchOrder` (line 55) and the 10s poll (line 110). Add:

```tsx
  const refreshPreview = useCallback(async () => {
    if (!params.id) return;
    try {
      const res = await getCancelPreview(params.id as string);
      setCancelPreview(res.success ? res.data : null);
    } catch {
      setCancelPreview(null);
    }
  }, [params.id]);

  useEffect(() => {
    refreshPreview();
  }, [refreshPreview]);
```

- [ ] **Step 3: Pass the new props to OrderTracker**

```tsx
  <OrderTracker
    ...existing props...
    initialPaymentStatus={order.payment_status}
    initialPaymentMethod={order.payment_method}
    initialRefundAmount={order.cancellation_refund_amount}
    onRefreshPreview={refreshPreview}
  />
```

(`refundedAmount={order.refunded_amount}` is added in Task 5, after the column exists — wiring it here would fail typecheck.)

### Task 3: OrderTracker — COD gate, partial-refund copy, panel-open refresh (TDD)

**Files:**
- Modify: `src/components/OrderTracker.tsx`
- Test: `src/tests/unit/components/OrderTracker.refundAmount.test.tsx`

- [ ] **Step 1: Add failing tests**

Append to the existing describe block in `OrderTracker.refundAmount.test.tsx`:

```tsx
  it('hides all refund copy for a COD order', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="preparing"
        initialPaymentMethod="cod"
        createdAt={new Date(Date.now() - 10 * 60_000).toISOString()}
        cancelPreview={{ ...preview }}
        onCancel={vi.fn()}
      />
    );
    expect(screen.queryByText(/You will get/)).toBeNull();
    expect(screen.queryByText(/Refund:/)).toBeNull();
  });

  it('shows the exact partially-refunded amount while the remainder is queued', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="cancelled"
        initialCancelledBy="customer"
        initialPaymentMethod="online"
        initialPaymentStatus="requires_refund"
        initialRefundAmount={500}
        refundedAmount={117.5}
        onCancel={vi.fn()}
      />
    );
    expect(screen.getByText(/₹117\.50 of ₹500 refunded/i)).toBeDefined();
  });
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run src/tests/unit/components/OrderTracker.refundAmount.test.tsx`
Expected: FAIL — COD test finds "You will get"; partial test finds no copy.

- [ ] **Step 3: Implement**

Add props (after `initialPaymentStatus`, around line 99):

```tsx
  initialPaymentStatus?: string | null;
  /** V-2: refund copy renders only for online payments. */
  initialPaymentMethod?: string | null;
  /** R-9: provider-refunded amount (rupees) — the exact, settled figure. */
  refundedAmount?: number | null;
  /** V-3: called when the customer opens the cancel confirm panel. */
  onRefreshPreview?: () => void;
```

Destructure `initialPaymentMethod = null, refundedAmount = null, onRefreshPreview` in the signature. Add state sync in the props-sync `useEffect` (line 143-152): nothing needed — `initialPaymentMethod` is static per order; read it directly. Add after line 158:

```tsx
  const isOnlinePay = initialPaymentMethod === 'online';
```

Gate the three text blocks (lines 158-186):

```tsx
  const effectiveRefundAmount = refundAmount ?? cancelPreview?.refundAmount ?? null;
  const refundedSoFar = refundedAmount ?? null;
  const isPartial = refundedSoFar != null && effectiveRefundAmount != null && refundedSoFar < effectiveRefundAmount;

  const refundPendingNotice = !isOnlinePay
    ? null
    : paymentStatus === 'requires_refund' || paymentStatus === 'refund_processing'
      ? isPartial
        ? `${formatINR(refundedSoFar!)} of ${formatINR(effectiveRefundAmount!)} refunded so far. The remainder is queued and will be processed automatically.`
        : `${effectiveRefundAmount != null && effectiveRefundAmount > 0 ? `Your refund of ${formatINR(effectiveRefundAmount)}` : 'Your refund'} is queued and will be processed automatically. If it does not arrive within a few hours, please contact support.`
      : null;

  const previewRefundText =
    isOnlinePay && cancelPreview && cancelPreview.refundAmount > 0
      ? `You will get ${formatINR(cancelPreview.refundAmount)} back.`
      : null;
```

`previewRetainedText` gains the same `isOnlinePay &&` prefix. `cancelledRefundText`:

```tsx
  const cancelledRefundText = !isOnlinePay
    ? null
    : effectiveRefundAmount != null && effectiveRefundAmount > 0
      ? isPartial && refundedSoFar != null
        ? `${formatINR(refundedSoFar)} of ${formatINR(effectiveRefundAmount)} refunded — the remainder is queued and will retry automatically.`
        : `Refund: ${formatINR(effectiveRefundAmount)} ${
            paymentStatus === 'refunded'
              ? 'has been refunded to your account.'
              : paymentStatus === 'requires_refund' || paymentStatus === 'refund_processing'
                ? 'is queued and will be processed automatically.'
                : 'will be processed to your original payment method.'
          }`
      : null;
```

Finally, hook the panel-open refresh — change line 814:

```tsx
  <button
    onClick={() => {
      onRefreshPreview?.();
      setShowCancelConfirm(true);
    }}
```

- [ ] **Step 4: Update existing tests + run**

In the same test file, change the `preview` const key `keptGst` → `foodGst` (done in Phase 0), and add `initialPaymentMethod="online"` to every existing render that expects refund copy. Run:

Run: `npx vitest run src/tests/unit/components/OrderTracker.refundAmount.test.tsx`
Expected: PASS (6 tests).

### Task 4: CancelledOrdersClient — gate tile, round2, partial display (TDD)

**Files:**
- Modify: `src/components/admin/CancelledOrdersClient.tsx:294-320`
- Test: `src/tests/unit/components/admin/CancelledOrdersClient.refundAmount.test.tsx`

- [ ] **Step 1: Add failing tests**

```tsx
  it('hides the refund tile for a COD cancellation', () => {
    render(
      <CancelledOrdersClient
        initialOrders={[{ ...baseOrder, payment_method: 'cod', cancellation_refund_amount: 500, cancellation_stage: 2 }]}
      />
    );
    expect(screen.queryByText(/Refund Amount/i)).toBeNull();
  });

  it('shows the provider-refunded amount when a partial refund landed', () => {
    render(
      <CancelledOrdersClient
        initialOrders={[{ ...baseOrder, payment_method: 'online', cancellation_refund_amount: 500, cancellation_stage: 2, refunded_amount: 117.5, refund_status: 'requires_refund' }]}
      />
    );
    expect(screen.getByText(/₹117\.5 of ₹500 refunded/i)).toBeDefined();
  });
```

(`baseOrder` = the existing test's online fixture, extracted to a const.)

- [ ] **Step 2: Implement**

Replace the tile block (lines 294-320):

```tsx
                    {isOnlinePay && order.cancellation_refund_amount != null && (
                      <div className="col-span-2 flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50 px-3 py-2.5">
                        <div>
                          <span className="block text-[9px] font-black text-slate-400 uppercase tracking-wider mb-0.5">
                            Refund Amount
                            {order.cancellation_stage != null ? ` · Stage ${order.cancellation_stage}` : ''}
                          </span>
                          <span className="font-black text-slate-900">
                            ₹{order.cancellation_refund_amount}
                          </span>
                        </div>
                        <div className="text-right">
                          <span className="block text-[9px] font-black text-slate-400 uppercase tracking-wider mb-0.5">
                            {order.refunded_amount != null && order.refunded_amount < order.cancellation_refund_amount
                              ? 'Refunded (partial)'
                              : 'Retained'}
                          </span>
                          <span className="font-bold text-slate-500">
                            {order.refunded_amount != null && order.refunded_amount < order.cancellation_refund_amount
                              ? `₹${order.refunded_amount} of ₹${order.cancellation_refund_amount} refunded`
                              : `₹${round2(Math.max(0, Number(order.total_amount) - Number(order.cancellation_refund_amount)))}`}
                          </span>
                        </div>
                      </div>
                    )}
```

Add `import { round2 } from '@/lib/billMath';` at the top. The `isOnlinePay` const already exists at line 172.

- [ ] **Step 3: Run tests**

Run: `npx vitest run src/tests/unit/components/admin/CancelledOrdersClient.refundAmount.test.tsx`
Expected: PASS.

### Task 5: `orders.refunded_amount` migration + refund persistence (TDD)

**Files:**
- Create: `supabase/migrations/20261026000000_order_refunded_amount.sql`
- Modify: `src/lib/refundExecution.ts`, `src/app/actions/ownerActions.ts` (cron sweep ~1519-1548)
- Test: `src/tests/unit/actions/refund-fee-cap.test.ts` (extend)

- [ ] **Step 1: Migration (restaurant-neutral, additive, RLS untouched)**

```sql
-- R-9: persist the provider's lifetime refunded amount so the customer/owner UI
-- can show the EXACT refunded figure, including partial-then-retry flows.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS refunded_amount NUMERIC(12,2);
```

- [ ] **Step 2: Extend `refundExecution.ts` — write the amount on every resolution**

Select `refunded_amount` in the initial fetch (line 39). Then:

Success path (lines 133-136):

```ts
    const { error: dbUpdateError } = await supabaseAdmin
      .from('orders')
      .update({
        payment_status: 'refunded',
        refund_status: 'refunded',
        refunded_amount: Number(payment.amount_refunded ?? 0) / 100,
      })
      .eq('id', orderId);
```

Reconcile path (lines 94-97) and recovered path (lines 156-160): add `refunded_amount: amountRefunded / 100` (in the reconcile path use `alreadyRefundedPaise / 100`).

Partial path (lines 173-177): add `refunded_amount: amountRefunded / 100` to the `requires_refund` update — this is the R-9 partial case.

- [ ] **Step 3: Owner cron sweep (`ownerActions.ts` ~1519-1548)** — wherever it writes `refund_status`/`payment_status` after reading provider `amount_refunded`, co-write `refunded_amount: Number(amount_refunded) / 100`.

- [ ] **Step 4: Extend `refund-fee-cap.test.ts`**

Add one test per path: after CASE B (partial 61774p landed), assert the orders update payload contained `refunded_amount: 617.74`. After CASE A recovery, assert `refunded_amount` equals the provider lifetime amount.

- [ ] **Step 5: Wire the page prop** — in `src/app/track/order/[id]/page.tsx`, add to the OrderTracker props from Task 2:

```tsx
    refundedAmount={order.refunded_amount}
```

(`OrderRecord` gains the field after the Task 5 typegen step.)

- [ ] **Step 6: Regenerate types + run**

Run: `npx supabase gen types typescript --local > src/types/database.types.ts` (or the repo's existing typegen command), then `npx vitest run src/tests/unit/actions/refund-fee-cap.test.ts`
Expected: PASS.

### Task 6: Rewrite the BUG-10 doc section (V-4)

**Files:**
- Modify: `docs/refund-core-fixes-bug-report.md:114-128`

- [ ] **Step 1: Replace the section** with:

```markdown
## POST-FIX DISCOVERY (2026-10-26, real test-mode gateway)

### BUG-10 — gross refund 400s were merchant balance insufficiency (NOT a fee cap)
**Location:** src/lib/refundExecution.ts (catch path) + ownerActions stale-sweep catch.
**What actually happened:** payment pay_TsVjbRSPZt743x (order d3bd8862, 63500p) rejected the
gross refund with 400 BAD_REQUEST_ERROR while the Razorpay test-mode merchant balance was low.
Earlier hypothesis of a "fee/tax refundable cap" was WRONG: once the balance recovered, the
full remaining 1726p refund succeeded (rfnd_TsYWbaqPO2fuFY) — the provider accepts refunds of
the full captured gross; fees are not deducted from refunds.
**Fix shipped:** no cap, no close-with-shortfall. `providerMaxRefundablePaise` and the
shortfall-close logic were REMOVED. A failed gross refund stays `requires_refund` and retries
on the next sweep; the only top-up is the provider's gross residual when an external partial
refund landed meanwhile (amount_refunded diff). The order closes `refunded` only when the
provider has actually paid the full entitlement.
**Proof:** src/tests/unit/actions/refund-fee-cap.test.ts (CASE A/B for executeRefund and the
cron sweep: no double refund, no shortfall close, full gross retried).
**Severity:** resolved — refunds are self-healing; the earlier "never closes" state only
existed while the merchant balance was exhausted.
```

Also fix the mojibake artifacts (`` `` `` → proper quotes) throughout the section.

### Task 7: Fix the E2E spec assertion order

**Files:**
- Modify: `src/tests/e2e/cod-cancel-window.spec.ts:145-150`

- [ ] **Step 1: Reorder** — the partial-refund copy lives inside the confirm panel (`OrderTracker.tsx:700-704`), so:

```ts
    // Stage 1 is still self-serve; the partial-refund disclosure is inside the panel
    await expect(page.locator('button:has-text("Cancel Order")')).toBeVisible({ timeout: 15000 });
    await page.click('button:has-text("Cancel Order")');
    await page.waitForSelector('button:has-text("Yes, Cancel Order")', { timeout: 5000 });
    await expect(page.getByText(/refund may be partial/i)).toBeVisible({ timeout: 15000 });
    await expect(page.locator('a:has-text("Call Restaurant")')).toBeHidden();
    await page.click('button:has-text("Keep Order")');
    await expect(page.locator('a:has-text("Call Restaurant")')).toBeVisible({ timeout: 15000 });
```

(The existing cancel-then-verify block at lines 152-156 continues unchanged after this.)

### Task 8: Full verification

- [ ] **Step 1:** `npm run lint` → 0 errors.
- [ ] **Step 2:** `npx vitest run src/tests/unit/actions/trackActions.cancelPreview.test.ts src/tests/unit/components/OrderTracker.refundAmount.test.tsx src/tests/unit/components/admin/CancelledOrdersClient.refundAmount.test.tsx src/tests/unit/actions/refund-fee-cap.test.ts src/tests/unit/lib/refundAmount.test.ts src/tests/unit/lib/computeOrderCancellation.test.ts` → all pass.
- [ ] **Step 3:** `npm run build` → success.
- [ ] **Step 4:** `npm run test:e2e:smoke` (or at minimum the cod-cancel spec) → pass.
- [ ] **Step 5:** Commit: `feat(refund): COD-honest refund UI, on-demand preview, persisted refunded_amount (V-2..V-5, R-9)`.

---

## Behavioral Verification Criteria (VCs)

Real-world behavior on localhost + throwaway Supabase + Razorpay test keys. Each must be observed, not inferred.

- **VC-P1-1 — COD customer never sees refund copy.**
  Place a COD order, backdate `created_at` 65s, load `/track/order/<id>`: no "You will get ₹X back" anywhere on the page. Open the cancel panel: no "Refund if you cancel now" box; only the partial-refund disclosure paragraph. Cancel: DB `cancellation_refund_amount` is STILL > 0 (audit preserved), but the cancelled page shows no "Refund: ₹X" text. Owner cancelled-orders card for this order: no Refund Amount tile.
- **VC-P1-2 — Online customer sees exact amounts at every stage.**
  Online order, cancel in-window → "Refund: ₹X has been refunded/queued" with X == total. Stage-2 cancel (assign rider via owner dashboard, wait out the window) → panel shows exactly ₹(bill.taxable) refund and "₹45 delivery fee is retained". Verify the queued amount equals what `cancelOrder` persisted (`cancellation_refund_amount`) — the preview and the charge must match to the paisa.
- **VC-P1-3 — Preview is fresh at the 30s boundary.**
  At T≈25s of the free window, open the cancel panel (panel-open refresh fires) and read the copy; it must show the free-cancel amount. Wait 8s, then confirm. `cancelOrder` recomputes at click → stage 1 charge; the UI corrects after the response, and the DB row shows stage 1. No stale "full refund" claim survives the confirm.
- **VC-P1-4 — Polls no longer query tax config.**
  Open a stage-2 tracking page, watch the server console/Supabase query log for 60s: `restaurant_profile` is queried at most ONCE (page-load preview), not every 10s. The 10s poll continues (order + rider location still refresh).
- **VC-P1-5 — Partial refund shows the exact paid figure.**
  On a test-mode payment, create a partial refund manually in the Razorpay dashboard (e.g. ₹117.50 of ₹500 entitlement), run the refund sweep (`recover-refunds` cron route with CRON_SECRET header). Expect: `orders.refunded_amount = 117.50`, `payment_status = 'requires_refund'` (remainder), track page shows "₹117.50 of ₹500 refunded — the remainder is queued", owner card shows "Refunded (partial) ₹117.5 of ₹500 refunded". Re-run the sweep → the residual 382.50 succeeds → `refunded_amount = 500`, copy flips to "Refund: ₹500 has been refunded".
- **VC-P1-6 — Doc truth.** `docs/refund-core-fixes-bug-report.md` contains no mention of `providerMaxRefundablePaise` or fee/tax cap as active behavior; grep confirms zero code references outside git history.

## Goal-Session Verification Map

Each row becomes one `goal_complete.checks` entry (command + exit code) or `criteria` entry (evidence paste). A goal is complete only when every row passes.

| VC | Check command | Pass condition | Evidence to paste |
|---|---|---|---|
| VC-P1-1 | `npx vitest run src/tests/unit/components/OrderTracker.refundAmount.test.tsx src/tests/unit/components/admin/CancelledOrdersClient.refundAmount.test.tsx` (COD-hidden cases from Tasks 3–4) + `npx playwright test src/tests/e2e/cod-cancel-window.spec.ts` | all exit 0; the E2E asserts COD `cancellation_refund_amount > 0` persists (audit preserved) while unit tests assert no refund copy renders | vitest + playwright summaries |
| VC-P1-2 | `npx vitest run src/tests/unit/actions/trackActions.cancelPreview.test.ts src/tests/unit/lib/computeOrderCancellation.test.ts src/tests/unit/lib/refundAmount.test.ts` | exit 0 — preview and `cancelOrder` share `computeCancellationRefund`, so amounts match to the paisa | vitest summaries |
| VC-P1-3 | Scripted manual check: backdate `created_at` to now−25s via Supabase, load `/track/order/<id>`, click Cancel Order, paste the `data-testid="cancel-refund-confirm"` text; wait 8s, confirm; then `select cancellation_stage, cancellation_refund_amount from orders where id='...'` | panel showed the free-cancel amount at open; DB row shows stage 1; UI corrected after confirm | pasted panel text + row JSON |
| VC-P1-4 | `npx vitest run src/tests/unit/actions/trackActions.cancelPreview.test.ts` (includes the tax-query-count / no-poll-tax assertions from Task 1) | exit 0 | vitest summary |
| VC-P1-5 | `curl -s -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/cron/recover-refunds`; SQL `select refunded_amount, payment_status from orders where id='...'`; re-run sweep | 1st: `refunded_amount=117.50`, `requires_refund`; 2nd: `500`, `refunded` | curl outputs + row JSONs + UI copy text |
| VC-P1-6 | `rg -n "providerMaxRefundablePaise" docs src` | no matches (rg exit 1 = clean) | command + result |
| (all) | `npm run lint` + `npm run build` | exit 0 | tails |
