# Manual KOT Print — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Execution method (user decision): Subagent-Driven Development (SDD).** Dispatch a fresh subagent per task and review each task's diff before dispatching the next. Execution order: Task 1 → 2 → 3 → 4 → 5 → 6 → 7.

**Goal:** Stop auto-printing a KOT when an order is accepted, and give the owner a manual "KOT" print button (visible on Confirmed and Preparing cards) — plus a hardware-free printer testing workflow via `npx escpos-emulator`.

**Architecture:** The print pipeline (`src/app/actions/printActions.ts` → `src/lib/printing/client.ts` → Electron `print-receipt` IPC → `electron/printer/*`) is NOT touched. We only remove the three automatic `printReceipt('kot', …)` triggers and add a manual UI path that reuses the exact same pipeline as the existing "Bill" button, gated by `printReady` (= `canPrint()`, true only inside the Electron desktop app). Testing without hardware uses `escpos-emulator` (npm, zero project code) which listens on TCP 9100 exactly like a real Epson.

**Tech Stack:** Next.js 16 App Router, React, TypeScript strict, Tailwind, Vitest + Testing Library, Electron 42, node-thermal-printer ^4.6.1 (root package.json).

**Docs (verified during research):**
- node-thermal-printer interface factory (`tcp://` → network): https://github.com/Klemen1337/node-thermal-printer (Context7 `/klemen1337/node-thermal-printer`)
- Epson raw ESC/POS over TCP 9100 is the official standard path: https://download4.epson.biz/sec_pubs/pos/reference_en/escpos/ and https://epson.com/Support/wa00977
- escpos-emulator (TCP 9100 + browser receipt preview): https://www.npmjs.com/package/escpos-emulator

**Out of scope / guardrails:**
- NO changes to `src/app/actions/printActions.ts`, `src/lib/printing/client.ts`, `electron/main.js`, `electron/printer/*` (print pipeline stays identical).
- NO changes to ready / out_for_delivery cards (they already have the Bill button).
- The repo has unrelated work-in-progress (push notifications, rider perf). Every `git add` in this plan lists ONLY this task's files — never `git add -A`.
- `KOT` button visibility rule: shown on cards in the **Confirmed** and **Preparing** statuses only; hidden on ready / out_for_delivery / delivered / cancelled.
- Manual KOT print is gated by `printReady` exactly like the Bill button (web browser users see a toast, no crash).

**Verification Criteria (VC) — behavioral, mocking the ideal runtime. A goal session is DONE only when VC-1 through VC-6 are proven by passing commands; VC-7 needs the user at the machine:**

| # | Criterion (ideal behavior) | How it is proven (behavioral mock, not a lint check) | Task |
|---|----------------------------|------------------------------------------------------|------|
| VC-1 | Accepting an order NEVER auto-prints a KOT (dashboard accept) | `@/lib/printing/client` module mocked; click Accept; `await` the accept chain to completion (`waitFor` on `acceptOrder`); assert `printReceipt` was never called | Task 1 |
| VC-2 | Accepting from the bell popup NEVER auto-prints a KOT | `window.electronAPI` mocked with the exact surface the layout reads (`onAcceptOrderFromBell` etc.); grab the callback the layout registered; invoke + await it inside `act`; assert `acceptOrder` called with the id AND `printReceipt` never called | Task 3 |
| VC-3 | Manual KOT button exists exactly where designed and nowhere else | OrderCard tests: KOT visible on confirmed + preparing when `onPrintKot` provided (Accept / Food Ready still present); absent without the prop; absent on ready and out_for_delivery; clicking fires `onPrintKot(order.id)` | Task 4 |
| VC-4 | Manual KOT reaches the print bridge through the desktop-app gate | `canPrint()` mocked `true` (simulates the Electron shell) → KOT button renders → click → `printReceipt('kot', orderId)` called; `canPrint()` mocked `false` (web browser) → no KOT button, no crash | Task 5 |
| VC-5 | Zero regressions in the untouched print pipeline | `src/tests/unit/printing/client.test.ts` + `src/tests/unit/printer/electronPrint.test.ts` stay green; lint clean; production build passes; all neighboring component suites green | Task 6 |
| VC-6 | The REAL KOT formatter + REAL transport produce a parseable KOT receipt with no hardware | Throwaway script calls the real `electron/printer/kot.js#buildKOT` with a real `PrintDTO` through real `node-thermal-printer` over TCP 9100 into `escpos-emulator` (1:1 wire-compatible fake Epson), then asserts via REST that the last receipt contains `KOT <orderNo>`, `Delivery`, and both item names | Task 7 |
| VC-7 | Human walkthrough in the desktop shell | Emulator + Electron app: Test Print, manual KOT on a confirmed card, Bill on a ready card; accept an order and observe NO KOT prints and no error toast | Task 7 |

---

### Task 1: Remove auto-print from `handleAccept` (dashboard) — test-first

**Files:**
- Modify: `src/tests/unit/components/OwnerDashboardClient.test.tsx` (mocks block lines 4-11 + 28-29; test at lines 123-130)
- Modify: `src/components/owner/OwnerDashboardClient.tsx` (auto-print block inside `handleAccept`, lines 161-165)

- [ ] **Step 1: Hoist `acceptOrder` into the shared mocks object**

In `src/tests/unit/components/OwnerDashboardClient.test.tsx`, edit the hoisted mocks (lines 4-11) to add `acceptOrder`:

```ts
const mocks = vi.hoisted(() => ({
  mockChannel: vi.fn(),
  mockOn: vi.fn(),
  mockSubscribe: vi.fn(),
  mockRemoveChannel: vi.fn(),
  mockGetOrdersForOwner: vi.fn(),
  printReceipt: vi.fn().mockResolvedValue({ ok: true }),
  acceptOrder: vi.fn().mockResolvedValue({ success: true }),
}));
```

And in the ownerActions mock factory (currently line 29), replace:

```ts
  acceptOrder: vi.fn().mockResolvedValue({ success: true }),
```

with:

```ts
  acceptOrder: mocks.acceptOrder,
```

- [ ] **Step 2: Flip the auto-print test into an anti-auto-print drift gate**

Replace the test at lines 123-130:

```tsx
  it('auto-prints KOT after a successful accept', async () => {
    const order = toOrderRecord(mockConfirmedOrder);
    render(<OwnerDashboardClient initialOrders={[order]} initialOnlineStatus={true} />);
    fireEvent.click(screen.getByRole('button', { name: /accept/i }));
    await waitFor(() =>
      expect(mocks.printReceipt).toHaveBeenCalledWith('kot', '00000000-0000-0000-0000-000000000001')
    );
  });
```

with:

```tsx
  it('does not auto-print KOT after a successful accept (manual print only)', async () => {
    const order = toOrderRecord(mockConfirmedOrder);
    render(<OwnerDashboardClient initialOrders={[order]} initialOnlineStatus={true} />);
    fireEvent.click(screen.getByRole('button', { name: /accept/i }));
    await waitFor(() =>
      expect(mocks.acceptOrder).toHaveBeenCalledWith('00000000-0000-0000-0000-000000000001')
    );
    expect(mocks.printReceipt).not.toHaveBeenCalled();
  });
```

The `waitFor` on `acceptOrder` guarantees the async accept chain has fully resolved before we assert `printReceipt` was never called — otherwise the assertion could pass spuriously before the promise chain reaches the (still existing) auto-print code.

- [ ] **Step 3: Run the test — expect FAIL (red)**

Run: `npx vitest run src/tests/unit/components/OwnerDashboardClient.test.tsx`
Expected: FAIL on the new test with `expected "printReceipt" to not be called at all, but actually been called 1 time` — because `handleAccept` still auto-prints. All other tests in the file must still PASS.

- [ ] **Step 4: Remove the auto-print block from `handleAccept`**

In `src/components/owner/OwnerDashboardClient.tsx`, inside `handleAccept`, delete lines 161-165:

```ts
        printReceipt('kot', orderId).then((res) => {
          if (!res.ok && res.error !== PRINT_SKIPPED) {
            push('KOT print failed: ' + res.error, 'error');
          }
        });
```

`handleAccept` after the edit (lines 154-173 become):

```ts
  const handleAccept = useCallback(async (orderId: string) => {
    pendingOrderIdsRef.current.add(orderId);
    setUpdating(orderId);
    try {
      const result = await acceptOrder(orderId);
      if (result.success) {
        setOrders(prev => prev.filter(o => o.id !== orderId));
      } else {
        push('Failed to accept: ' + result.error, 'error');
      }
    } finally {
      pendingOrderIdsRef.current.delete(orderId);
      setUpdating(null);
    }
  }, [push]);
```

Do NOT touch the import on line 14 yet — `printReceipt`, `canPrint`, `PRINT_SKIPPED` are all still used by `handlePrintBill` (lines 376-381) and `printReady` (lines 41-42).

- [ ] **Step 5: Run the test — expect PASS (green)**

Run: `npx vitest run src/tests/unit/components/OwnerDashboardClient.test.tsx`
Expected: all tests PASS, including the flipped drift gate.

- [ ] **Step 6: Commit (this task's files only)**

```bash
git add src/tests/unit/components/OwnerDashboardClient.test.tsx src/components/owner/OwnerDashboardClient.tsx
git commit -m "feat(orders): stop auto-printing KOT on accept (dashboard)"
```

---

### Task 2: Remove auto-print from the bell popup paths (admin layout)

**Files:**
- Modify: `src/app/admin/layout.tsx` (import line 36; IPC listener block lines 317-321; `handleAcceptFromBell` lines 345-349)

- [ ] **Step 1: Remove the auto-print block from the bell IPC listener**

In `src/app/admin/layout.tsx`, inside the `onAcceptOrderFromBell` listener, delete lines 317-321:

```ts
              printReceipt('kot', orderData.id).then((res) => {
                if (!res.ok && res.error !== PRINT_SKIPPED) {
                  push('KOT print failed: ' + res.error, 'error');
                }
              });
```

That section then reads:

```ts
            if (result.success) {
              setConfirmedOrders(prev => prev.filter(o => o.id !== orderData.id));
              notifiedOrderIdsRef.current.delete(orderData.id);
              api.reportAcceptResult?.({ id: orderData.id, success: true });
            } else {
```

- [ ] **Step 2: Remove the auto-print block from `handleAcceptFromBell`**

Delete lines 345-349:

```ts
        printReceipt('kot', orderId).then((res) => {
          if (!res.ok && res.error !== PRINT_SKIPPED) {
            push('KOT print failed: ' + res.error, 'error');
          }
        });
```

That function then reads:

```ts
  const handleAcceptFromBell = async (orderId: string) => {
    try {
      const { acceptOrder } = await import('@/app/actions/ownerActions');
      const result = await acceptOrder(orderId);
      if (result.success) {
        setConfirmedOrders(prev => prev.filter(o => o.id !== orderId));
        notifiedOrderIdsRef.current.delete(orderId);
      } else {
        push('Failed to accept: ' + result.error, 'error');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Network error — check connection and try again';
      push('Failed to accept: ' + message, 'error');
    }
  };
```

- [ ] **Step 3: Remove the now-unused import**

Delete line 36 entirely:

```ts
import { printReceipt, PRINT_SKIPPED } from '@/lib/printing/client';
```

- [ ] **Step 4: Drift gate — no print references left in the layout**

Run: `rg -n "printReceipt|PRINT_SKIPPED" src/app/admin/layout.tsx`
Expected: exit code 1, zero matches.

- [ ] **Step 5: Sanity-run the AdminLayout tests**

Run: `npx vitest run src/tests/unit/components/AdminLayout.test.tsx`
Expected: PASS (this file has no print assertions; confirms the layout still renders/behaves).

- [ ] **Step 6: Commit (this task's file only)**

```bash
git add src/app/admin/layout.tsx
git commit -m "feat(orders): stop auto-printing KOT on bell popup accept"
```

---

### Task 3: Behavioral gate — bell popup accept never auto-prints

**Files:**
- Modify: `src/tests/unit/components/AdminLayout.test.tsx` (import line 4; new `vi.mock` after line 28; hoisted mocks lines 57-68; new test before the closing `});` at line 188)

**Why this test exists:** the layout has no test covering the bell IPC accept flow. This test mocks the IDEAL runtime — `window.electronAPI` present, the printing module mocked — and asserts the invariant "accept succeeds, no print happens". If anyone re-adds auto-print to the bell paths later, this test fails.

- [ ] **Step 1: Import `acceptOrder` and add the printing mock**

Change line 4:

```ts
import { getConfirmedOrders } from '@/app/actions/ownerActions';
```

to:

```ts
import { acceptOrder, getConfirmedOrders } from '@/app/actions/ownerActions';
```

Directly after the adminActions mock (after line 28 `});`), add:

```ts
vi.mock('@/lib/printing/client', () => ({
  printReceipt: mocks.printReceipt,
  canPrint: () => false,
  PRINT_SKIPPED: 'PRINT_SKIPPED_NO_ELECTRON',
}));
```

Add to the hoisted `mocks` object (lines 57-68), before the closing `}));`:

```ts
  printReceipt: vi.fn().mockResolvedValue({ ok: true }),
```

- [ ] **Step 2: Add the behavioral bell-accept test**

Inside `describe('AdminLayout Electron Bell Triggers', ...)`, after the last test (before the final `});` at line 188), add:

```tsx
  it('accepts bell orders without auto-printing KOT (manual print only)', async () => {
    const win = window as unknown as { electronAPI: typeof mockElectronAPI };
    win.electronAPI = mockElectronAPI;

    render(
      <AdminLayout>
        <div>Content</div>
      </AdminLayout>
    );

    const bellAccept = mockElectronAPI.onAcceptOrderFromBell.mock
      .calls[0][0] as (orderData: { id: string }) => Promise<void>;
    await act(async () => {
      await bellAccept({ id: '00000000-0000-0000-0000-000000000001' });
    });

    expect(vi.mocked(acceptOrder)).toHaveBeenCalledWith('00000000-0000-0000-0000-000000000001');
    expect(mocks.printReceipt).not.toHaveBeenCalled();

    delete (window as unknown as Record<string, unknown>).electronAPI;
  });
```

- [ ] **Step 3: Run — expect PASS (green, post-removal)**

Run: `npx vitest run src/tests/unit/components/AdminLayout.test.tsx`
Expected: all tests PASS, including the new gate. (If run BEFORE Task 2's removal this test would fail — that is the drift-gate property; by execution order it runs after removal.)

- [ ] **Step 4: Commit (this task's file only)**

```bash
git add src/tests/unit/components/AdminLayout.test.tsx
git commit -m "test(orders): bell popup accept must never auto-print KOT (drift gate)"
```

---

### Task 4: Add the manual KOT button to OrderCard — test-first

**Files:**
- Modify: `src/tests/unit/components/OrderCard.test.tsx` (append tests after line 310, inside the existing `describe`)
- Modify: `src/components/owner/OrderCard.tsx` (props interface line 30; confirmed block lines 346-353; preparing block lines 354-361)

- [ ] **Step 1: Write the failing OrderCard tests**

Append inside the existing `describe('OrderCard unified action buttons [Gap1 rev.]', ...)` block, after the `shows Print Bill on out_for_delivery orders too` test (current line 310):

```tsx
  it('shows Print KOT on confirmed orders when onPrintKot is provided', () => {
    const order = toOrderRecord(createMockOrderRow({ order_status: 'confirmed' }));
    render(
      <OrderCard
        order={order}
        updating={false}
        onAccept={vi.fn()}
        onFoodReady={vi.fn()}
        onDispatch={vi.fn()}
        onPrintKot={vi.fn()}
      />
    );
    expect(screen.getByText('KOT')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /accept/i })).toBeInTheDocument();
  });

  it('fires onPrintKot with the order id when KOT is clicked', () => {
    const onPrintKot = vi.fn();
    const order = toOrderRecord(createMockOrderRow({ order_status: 'confirmed' }));
    render(
      <OrderCard
        order={order}
        updating={false}
        onAccept={vi.fn()}
        onFoodReady={vi.fn()}
        onDispatch={vi.fn()}
        onPrintKot={onPrintKot}
      />
    );
    fireEvent.click(screen.getByText('KOT'));
    expect(onPrintKot).toHaveBeenCalledWith(order.id);
  });

  it('shows Print KOT on preparing orders when onPrintKot is provided', () => {
    const order = toOrderRecord(createMockOrderRow({ order_status: 'preparing' }));
    render(
      <OrderCard
        order={order}
        updating={false}
        onAccept={vi.fn()}
        onFoodReady={vi.fn()}
        onDispatch={vi.fn()}
        onPrintKot={vi.fn()}
      />
    );
    expect(screen.getByText('KOT')).toBeInTheDocument();
  });

  it('hides Print KOT without the prop', () => {
    const order = toOrderRecord(createMockOrderRow({ order_status: 'confirmed' }));
    render(
      <OrderCard
        order={order}
        updating={false}
        onAccept={vi.fn()}
        onFoodReady={vi.fn()}
        onDispatch={vi.fn()}
      />
    );
    expect(screen.queryByText('KOT')).not.toBeInTheDocument();
  });

  it('does not show Print KOT on ready or out_for_delivery orders', () => {
    const readyOrder = toOrderRecord(createMockOrderRow({ order_status: 'ready' }));
    render(
      <OrderCard
        order={readyOrder}
        updating={false}
        onAccept={vi.fn()}
        onFoodReady={vi.fn()}
        onDispatch={vi.fn()}
        onPrintKot={vi.fn()}
      />
    );
    expect(screen.queryByText('KOT')).not.toBeInTheDocument();

    const deliveredOrder = toOrderRecord(
      createMockOrderRow({ order_status: 'out_for_delivery' })
    );
    render(
      <OrderCard
        order={deliveredOrder}
        updating={false}
        onAccept={vi.fn()}
        onFoodReady={vi.fn()}
        onDispatch={vi.fn()}
        onPrintKot={vi.fn()}
      />
    );
    expect(screen.queryByText('KOT')).not.toBeInTheDocument();
  });
```

- [ ] **Step 2: Run the tests — expect FAIL (red)**

Run: `npx vitest run src/tests/unit/components/OrderCard.test.tsx`
Expected: the 5 new KOT tests FAIL (`Unable to find an element with the text: KOT` / TS error for unknown prop `onPrintKot`); all existing tests PASS.

- [ ] **Step 3: Add the `onPrintKot` prop**

In `src/components/owner/OrderCard.tsx`, in `interface OrderCardProps` (line 30), after `onPrintBill`:

```ts
  onPrintBill?: (id: string) => void;
  onPrintKot?: (id: string) => void;
```

- [ ] **Step 4: Add the KOT button to the confirmed block**

Replace the confirmed block (lines 346-353):

```tsx
          {order.order_status === 'confirmed' && (
            <button
              onClick={() => onAccept(order.id)}
              className="flex-1 flex items-center justify-center gap-2 px-6 py-2.5 bg-green-500 hover:bg-green-600 text-white rounded-xl text-[10px] font-semibold uppercase tracking-wide btn-press"
            >
              <CheckCircle2 size={14} /> Accept (5 min)
            </button>
          )}
```

with:

```tsx
          {order.order_status === 'confirmed' && (
            <>
              {onPrintKot && (
                <button
                  type="button"
                  onClick={() => onPrintKot(order.id)}
                  disabled={updating}
                  className="flex items-center justify-center gap-2 px-4 py-2.5 bg-white text-gray-700 rounded-xl border border-gray-200 hover:bg-gray-50 text-[10px] font-semibold uppercase tracking-wide btn-press disabled:opacity-50"
                >
                  <Printer size={14} /> KOT
                </button>
              )}
              <button
                onClick={() => onAccept(order.id)}
                className="flex-1 flex items-center justify-center gap-2 px-6 py-2.5 bg-green-500 hover:bg-green-600 text-white rounded-xl text-[10px] font-semibold uppercase tracking-wide btn-press"
              >
                <CheckCircle2 size={14} /> Accept (5 min)
              </button>
            </>
          )}
```

(The KOT button reuses the exact Bill-button style: white bg, gray border, `Printer` lucide icon, non-`flex-1` secondary placement; `Printer` is already imported on line 5.)

- [ ] **Step 5: Add the KOT button to the preparing block**

Replace the preparing block (lines 354-361):

```tsx
          {order.order_status === 'preparing' && (
            <button
              onClick={() => onFoodReady(order.id)}
              className="flex-1 flex items-center justify-center gap-2 px-6 py-2.5 bg-emerald-50 text-emerald-600 rounded-xl border border-emerald-100 hover:bg-emerald-600 hover:text-white text-[10px] font-semibold uppercase tracking-wide btn-press"
            >
              <CheckCircle2 size={14} /> Food Ready
            </button>
          )}
```

with:

```tsx
          {order.order_status === 'preparing' && (
            <>
              {onPrintKot && (
                <button
                  type="button"
                  onClick={() => onPrintKot(order.id)}
                  disabled={updating}
                  className="flex items-center justify-center gap-2 px-4 py-2.5 bg-white text-gray-700 rounded-xl border border-gray-200 hover:bg-gray-50 text-[10px] font-semibold uppercase tracking-wide btn-press disabled:opacity-50"
                >
                  <Printer size={14} /> KOT
                </button>
              )}
              <button
                onClick={() => onFoodReady(order.id)}
                className="flex-1 flex items-center justify-center gap-2 px-6 py-2.5 bg-emerald-50 text-emerald-600 rounded-xl border border-emerald-100 hover:bg-emerald-600 hover:text-white text-[10px] font-semibold uppercase tracking-wide btn-press"
              >
                <CheckCircle2 size={14} /> Food Ready
              </button>
            </>
          )}
```

Do NOT touch the ready (lines 362-389) or out_for_delivery (lines 390-415) blocks — KOT is intentionally hidden there.

- [ ] **Step 6: Run the tests — expect PASS (green)**

Run: `npx vitest run src/tests/unit/components/OrderCard.test.tsx`
Expected: all tests PASS (existing + 5 new).

- [ ] **Step 7: Commit (this task's files only)**

```bash
git add src/tests/unit/components/OrderCard.test.tsx src/components/owner/OrderCard.tsx
git commit -m "feat(orders): manual Print KOT button on confirmed and preparing cards"
```

---

### Task 5: Wire manual KOT printing in OwnerDashboardClient — test-first

**Files:**
- Modify: `src/tests/unit/components/OwnerDashboardClient.test.tsx` (mocks lines 4-11, 45-49; new tests)
- Modify: `src/components/owner/OwnerDashboardClient.tsx` (new `handlePrintKot` after `handlePrintBill` line 381; prop passes at lines 424 and 463)

- [ ] **Step 1: Make `canPrint` a configurable mock**

In `src/tests/unit/components/OwnerDashboardClient.test.tsx`, add to the hoisted `mocks` object (after the `acceptOrder` line added in Task 1):

```ts
  canPrint: vi.fn(() => false),
```

and in the printing mock factory (lines 45-49) replace:

```ts
vi.mock('@/lib/printing/client', () => ({
  printReceipt: mocks.printReceipt,
  canPrint: () => false,
  PRINT_SKIPPED: 'PRINT_SKIPPED_NO_ELECTRON',
}));
```

with:

```ts
vi.mock('@/lib/printing/client', () => ({
  printReceipt: mocks.printReceipt,
  canPrint: mocks.canPrint,
  PRINT_SKIPPED: 'PRINT_SKIPPED_NO_ELECTRON',
}));
```

- [ ] **Step 2: Write the failing wiring tests**

Append after the drift-gate test from Task 1:

```tsx
  it('prints KOT when the KOT button is clicked', async () => {
    mocks.canPrint.mockReturnValue(true);
    const order = toOrderRecord(mockConfirmedOrder);
    render(<OwnerDashboardClient initialOrders={[order]} initialOnlineStatus={true} />);
    fireEvent.click(await screen.findByRole('button', { name: /kot/i }));
    await waitFor(() =>
      expect(mocks.printReceipt).toHaveBeenCalledWith('kot', '00000000-0000-0000-0000-000000000001')
    );
  });

  it('hides the KOT button when printing is not available (web browser)', async () => {
    mocks.canPrint.mockReturnValue(false);
    const order = toOrderRecord(mockConfirmedOrder);
    render(<OwnerDashboardClient initialOrders={[order]} initialOnlineStatus={true} />);
    await waitFor(() => expect(mocks.canPrint).toHaveBeenCalled());
    expect(screen.queryByText('KOT')).not.toBeInTheDocument();
  });
```

(`printReady` is set by a mount effect from `canPrint()`, so the KOT button appears one tick after mount — `findByRole` waits for it.)

- [ ] **Step 3: Run the tests — expect FAIL (red)**

Run: `npx vitest run src/tests/unit/components/OwnerDashboardClient.test.tsx`
Expected: `prints KOT when the KOT button is clicked` FAILS (no KOT button rendered yet); the hidden-button test PASSES; all previous tests still PASS.

- [ ] **Step 4: Add `handlePrintKot`**

In `src/components/owner/OwnerDashboardClient.tsx`, directly after `handlePrintBill` (lines 376-381), add:

```ts
  const handlePrintKot = useCallback(async (orderId: string) => {
    const res = await printReceipt('kot', orderId);
    if (!res.ok) {
      push(res.error === PRINT_SKIPPED ? 'Printing requires the desktop app' : 'Print failed: ' + res.error, 'error');
    }
  }, [push]);
```

- [ ] **Step 5: Pass `onPrintKot` to the Confirmed and Kitchen sections only**

In the Confirmed section (after line 424 `onPrintBill={printReady ? handlePrintBill : undefined}`):

```tsx
                  onPrintBill={printReady ? handlePrintBill : undefined}
                  onPrintKot={printReady ? handlePrintKot : undefined}
```

In the Kitchen section (after line 463 `onPrintBill={printReady ? handlePrintBill : undefined}`):

```tsx
                onPrintBill={printReady ? handlePrintBill : undefined}
                onPrintKot={printReady ? handlePrintKot : undefined}
```

Do NOT add `onPrintKot` to the Dispatched section (line ~495) — KOT is intentionally not offered there.

- [ ] **Step 6: Run the tests — expect PASS (green)**

Run: `npx vitest run src/tests/unit/components/OwnerDashboardClient.test.tsx`
Expected: all tests PASS.

- [ ] **Step 7: Commit (this task's files only)**

```bash
git add src/tests/unit/components/OwnerDashboardClient.test.tsx src/components/owner/OwnerDashboardClient.tsx
git commit -m "feat(orders): wire manual KOT print through the desktop-app gate"
```

---

### Task 6: Tier-2 verification (lint + touched suites + build)

**Files:** none (verification only)

- [ ] **Step 1: Lint (includes type checking)**

Run: `npm run lint`
Expected: zero errors.

- [ ] **Step 2: Run every touched and neighboring unit suite**

Run:
```
npx vitest run src/tests/unit/components/OwnerDashboardClient.test.tsx src/tests/unit/components/OrderCard.test.tsx src/tests/unit/components/owner/OwnerDashboardClient.test.tsx src/tests/unit/components/owner/OrderCardMemo.test.tsx src/tests/unit/components/AdminLayout.test.tsx
```
Expected: all PASS. (The `owner/` subdirectory has a second OwnerDashboardClient suite with no print assertions; OrderCardMemo renders the same card — both must stay green.)

- [ ] **Step 3: Production build**

Run: `npm run build`
Expected: build succeeds with no type errors.

- [ ] **Step 4: No commit needed** — verification only. If anything fails, fix within the already-committed files and re-run from Step 1.

---

### Task 7: Hardware-free print proof + manual workflow (no project code)

**Files:** none (operational procedure; zero project code)

- [ ] **Step 0 (executor housekeeping):** If the research demo emulator PTY (`pty_b2364810`) is still running, kill it with `pty_kill` — it holds port 9100 and port 3000.

- [ ] **Step 1: Start the fake printer (fake Epson on TCP 9100, UI on 3001)**

PowerShell, separate terminal (Next.js dev will own port 3000, so the emulator's receipt viewer moves to 3001):

```powershell
$env:HTTP_PORT = "3001"
npx escpos-emulator
```

Expected output: `[escpos-emulator] Printer "Printer" (default) — Epson TM-M30III, TCP port 9100` and it stays running. (`TCP_PORT` stays 9100 because `electron/printer/printReceipt.js` prints to `tcp://<ip>:9100`; `HTTP_PORT` is only the receipt viewer/API.)

- [ ] **Step 2: Scripted receipt-content proof (VC-6)**

Write a THROWAWAY script to `C:\Users\iamku\AppData\Local\Temp\opencode\verify-kot-print.cjs` (NOT inside the repo). It exercises the REAL KOT formatter (`electron/printer/kot.js#buildKOT`) and the REAL transport config with a real `PrintDTO` shape (from `src/types/print.ts`):

```js
const path = require('node:path');
const repoRoot = 'E:/desktop/go4bite/go4bite-code';
const { ThermalPrinter, PrinterTypes } = require(path.join(repoRoot, 'node_modules', 'node-thermal-printer'));
const { buildKOT } = require(path.join(repoRoot, 'electron', 'printer', 'kot.js'));

const dto = {
  orderNo: '#GR-VC-1',
  createdAt: new Date().toISOString(),
  customerName: 'VC Customer',
  customerPhone: '9999999999',
  customerAddress: 'VC Address',
  items: [
    { name: 'Margherita Pizza', price: 250, quantity: 1 },
    { name: 'Veg Hakka Noodles', price: 180, quantity: 2 },
  ],
  itemsSubtotal: 610,
  discountAmount: 0,
  deliveryFee: 40,
  totalAmount: 650,
  paymentMethod: 'cod',
  restaurant: {
    name: 'VC Restaurant', address: 'A', city: 'B', state: 'C',
    pincode: 'D', phone: 'E', gstin: 'F', taxEnabled: false,
  },
};

(async () => {
  const printer = new ThermalPrinter({
    type: PrinterTypes.EPSON,
    interface: 'tcp://127.0.0.1:9100',
    width: 48,
    timeout: 3000,
  });
  buildKOT(printer, dto);
  await printer.execute();
  console.log('PRINT SENT OK');
})().catch((err) => { console.error('PRINT FAILED', err.message); process.exit(1); });
```

Run: `node C:\Users\iamku\AppData\Local\Temp\opencode\verify-kot-print.cjs`
Expected: `PRINT SENT OK` (this exact pattern was proven live during research).

Then assert the receipt content via the emulator's REST API — string-match the raw JSON so it works regardless of the response's line-object shape (PowerShell):

```powershell
$json = (Invoke-WebRequest "http://localhost:3001/api/printers/default/receipts/last").Content
if ($json -match 'KOT #GR-VC-1' -and $json -match 'Margherita Pizza' -and $json -match 'Veg Hakka Noodles' -and $json -match 'Delivery') { 'VC-6 PROVEN' } else { 'VC-6 FAILED'; $json }
```

Expected: `VC-6 PROVEN`. If it fails, print `$json` and inspect which expected line is missing.

- [ ] **Step 3: Delete the throwaway script**

```powershell
Remove-Item C:\Users\iamku\AppData\Local\Temp\opencode\verify-kot-print.cjs
```

- [ ] **Step 4: Start the app**

Run: `npm run electron:dev` (waits for Next on localhost:3000, then opens the desktop shell). Log in as owner.

- [ ] **Step 5: Point the app at the fake printer**

In the desktop app: Settings → printer settings → Printer IP `127.0.0.1` → save.

- [ ] **Step 6: Test print, manual KOT, manual bill (VC-7)**

1. Click **Test Print** → a "PRINTER TEST" slip appears in the browser at `http://localhost:3001`.
2. Accept nothing first — on a **Confirmed** order card, click the new **KOT** button → a kitchen ticket (header + item rows) appears at `localhost:3001`, and NO KOT is printed automatically when the order is accepted.
3. On a **Ready** / **Out for Delivery** card, click **Bill** → bill slip appears (unchanged behavior).
4. Accept a new order (bell popup and dashboard accept) → confirm NO KOT prints anywhere and no error toast appears.

- [ ] **Step 7: Real printer later (same workflow, real IP)**

Swap `127.0.0.1` for the printer's IP (the printer prints its own IP on startup when enabled). Hardware checklist: printer and PC on the same network, ESC/POS / RAW mode enabled on the Epson, TCP port 9100 open (no firewall block), `npx escpos-emulator` stopped so it doesn't hold port 9100.

---

## Self-Review (done at plan-writing time)

1. **Spec coverage:** auto-print removal (3 sites: Task 1 `handleAccept`, Task 2 bell listener + `handleAcceptFromBell`, unused import) ✓; behavioral bell gate (Task 3 / VC-2) ✓; manual KOT button on Confirmed + Preparing (Task 4 / VC-3) ✓; wiring gated by `printReady` (Task 5 / VC-4) ✓; hidden on ready/out_for_delivery (Task 4 tests) ✓; anti-auto-print drift gate tests (Tasks 1 + 3 / VC-1 + VC-2) ✓; regression tier-2 verification (Task 6 / VC-5) ✓; printer-less testing with scripted receipt-content proof (Task 7 / VC-6) ✓; human walkthrough (Task 7 Step 6 / VC-7) ✓; print pipeline untouched ✓.
2. **Placeholders:** none — every step has exact code or exact commands.
3. **Type consistency:** `onPrintKot?: (id: string) => void` used identically in OrderCard props (Task 4), wiring (Task 5), and tests; `printReceipt('kot', orderId)` signature matches `handlePrintBill`'s `'bill'` usage; `PrintDTO` shape in the Task 7 script matches `src/types/print.ts` and what `buildKOT` reads (`createdAt`, `orderNo`, `items[].name/quantity`); mock names (`mocks.acceptOrder`, `mocks.canPrint`, `mocks.printReceipt`) consistent across tasks.
