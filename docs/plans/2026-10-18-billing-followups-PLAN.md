# Billing Follow-ups Implementation Plan — Checkout tax display + printed-bill payment line

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the customer checkout show tax information that reconciles **exactly** with the printed bill, and stop the printed bill from mislabeling COD orders as "Paid Online" — plus gate COD behind a build-time flag.

**Architecture:** Display-only changes. The on-screen tax block is a Zomato-style collapsible **Bill Details** section filled with the *same rows and values the thermal printer emits*, so a customer can tick the screen against the printed bill. Parity is guaranteed by porting `electron/printer/billMath.js` to TypeScript (`src/lib/billMath.ts`) and cross-checking the two in a test. No pricing/offer/order logic changes.

**Tech Stack:** Next.js (App Router, client components), React, TypeScript strict (no `any`), Tailwind, Vitest + Testing Library (jsdom), Electron printer module (CommonJS).

**Source handoff:** `docs/handoffs/2026-10-18-billing-followups.md`

---

## Locked Decisions

| # | Decision | Choice |
|---|----------|--------|
| A | Tax display | **Bill-parity "Bill Details"** — Zomato-style collapsible containing the *same rows/values the printer emits*. Supersedes the earlier "single inclusive line" (A1) pick. |
| A2 | Extra pattern | **"Prices include GST" microcopy only.** Defer address-chip / header-ETA / payment-failure-message items (not bill-related). |
| Surface | Where | `CheckoutForm.tsx` Order Summary only. `CheckoutSummary.tsx` untouched. |
| Config source | Tax read | New public, rate-limited action `getPublicCheckoutConfig()` in `restaurantProfileActions.ts`. |
| B | COD gating | Env flag `NEXT_PUBLIC_ENABLE_COD` (default **off**). No admin DB toggle. |

## Bill-parity contract (verified)

The printed bill (`electron/printer/bill.js`) emits, in order:
`Sub Total` → `Discount` (if >0) → `Taxable Value` (if taxed) → `CGST {rate/2}%` / `SGST {rate/2}%` (if taxed && taxTotal>0) → `Delivery Fee` (if >0) → `Round off` (if ≠0) → `GRAND TOTAL`. Money is `toFixed(2)` (`electron/printer/format.js`).

Parity holds because both sides use one function:
- `createOrder` sets `total_amount = max(0, subtotal − discount) + deliveryFee` with **no grand-total rounding** (`src/app/actions/orderActions.ts:233`), so `computeBillMath().roundOff` is always `0` → the "Round off" row never prints. Screen mirrors it under the same `≠0` guard.
- Bill `taxable = itemsSubtotal − discount`; on screen `totalPrice − offerResult.discountAmount` (`src/lib/offers.ts:71`: `finalTotal = (subtotal − discount) + deliveryFee`).

The screen Bill Details uses **the bill's labels and 2-dp values**.

## File Structure

| File | Action | Responsibility |
|------|--------|----------------|
| `electron/printer/bill.js` | modify (~1 line) | data-driven payment line |
| `src/tests/unit/printer/electronPrint.test.ts` | modify | assert COD/online branches |
| `src/lib/billMath.ts` | **create** | TS port of `billMath.js` — parity source of truth |
| `src/tests/unit/lib/billMath.test.ts` | **create** | port tests + cross-check vs CJS source |
| `src/app/actions/restaurantProfileActions.ts` | modify | add public `getPublicCheckoutConfig()` |
| `src/components/BillDetails.tsx` | **create** | presentational collapsible using `billMath` |
| `src/components/CheckoutForm.tsx` | modify | fetch tax cfg on mount; render `<BillDetails>`; gate COD button |
| `src/tests/unit/components/CheckoutForm.tax.test.tsx` | **create** | render tax on/off + COD show/hide |

---

## Task 1 — Printed-bill payment line (data-driven)

**Files:** `electron/printer/bill.js:69`, `src/tests/unit/printer/electronPrint.test.ts:119-130`

- [ ] **Step 1: Update the failing assertion** — replace the test at lines 124-130 with:
```ts
it('prints Pay on Delivery for cod and Paid Online otherwise; never a standalone PAID stamp', () => {
  const cod = makePrinterStub();
  buildBill(cod, { ...dto, paymentMethod: 'cod' });
  expect(cod.calls).toContain('println:Pay on Delivery');
  expect(cod.calls).not.toContain('println:Paid Online');
  expect(cod.calls.some((c) => c === 'println:PAID')).toBe(false);

  const online = makePrinterStub();
  buildBill(online, { ...dto, paymentMethod: 'online' });
  expect(online.calls).toContain('println:Paid Online');
});
```
- [ ] **Step 2: Run → expect FAIL** `npx vitest run src/tests/unit/printer/electronPrint.test.ts`
- [ ] **Step 3: Implement** — replace `bill.js:69`:
```js
printer.println(dto.paymentMethod === 'cod' ? 'Pay on Delivery' : 'Paid Online');
```
- [ ] **Step 4: Run → expect PASS** (line 119's `Paid Online` assertion still holds: `dto.paymentMethod === 'online'`).
- [ ] **Step 5: Commit** `fix(billing): data-driven bill payment line (COD vs online)`

## Task 2 — COD gating via env flag

**Files:** `src/components/CheckoutForm.tsx` (constants near :24-25; button :1220-1236)

- [ ] **Step 1: Add constant** beside `ONLINE_PAY_ENABLED`:
```ts
const COD_ENABLED = process.env.NEXT_PUBLIC_ENABLE_COD === 'true';
```
- [ ] **Step 2: Wrap the COD button** (1220-1236) in `{COD_ENABLED && ( ... )}`.
- [ ] **Step 3: Edge-case guard** — when `!paymentCfg.enabled && !COD_ENABLED`, render a muted "Online ordering is currently unavailable." note instead of any pay button.
- [ ] **Step 4: Document** `NEXT_PUBLIC_ENABLE_COD=false` in `.env.example`.
- [ ] **Step 5: Verify** `npx vitest run src/tests/unit/components/CheckoutForm.test.tsx` + `npm run lint`.
- [ ] **Step 6: Commit** `feat(checkout): gate Cash on Delivery behind NEXT_PUBLIC_ENABLE_COD (default off)`

> `NEXT_PUBLIC_ENABLE_COD` must be read as a literal `process.env.NEXT_PUBLIC_*` so Next inlines it at build.

## Task 3 — TS bill-math port (parity source)

**Files:** create `src/lib/billMath.ts`, `src/tests/unit/lib/billMath.test.ts`

- [ ] **Step 1: Failing test** — copy the four `computeBillMath` vectors from `electronPrint.test.ts:59-90` importing `@/lib/billMath`.
- [ ] **Step 2: Run → FAIL** `npx vitest run src/tests/unit/lib/billMath.test.ts`
- [ ] **Step 3: Implement** (verbatim port; TS strict, no `any`):
```ts
export interface BillMathInput {
  itemsSubtotal: number; discountAmount?: number; deliveryFee?: number;
  totalAmount: number; taxEnabled: boolean; gstRate?: number;
}
export interface BillMath {
  taxable: number; base: number; cgst: number; sgst: number; taxTotal: number; roundOff: number;
}
export function round2(n: number): number {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}
export function computeBillMath(input: BillMathInput): BillMath {
  const subtotal = round2(input.itemsSubtotal);
  const discount = round2(input.discountAmount || 0);
  const delivery = round2(input.deliveryFee || 0);
  const grand = round2(input.totalAmount);
  const taxable = round2(subtotal - discount);
  const rate = Number(input.gstRate) > 0 ? Number(input.gstRate) : 5;
  if (!input.taxEnabled) {
    return { taxable, base: taxable, cgst: 0, sgst: 0, taxTotal: 0, roundOff: round2(grand - (taxable + delivery)) };
  }
  const taxTotal = round2((taxable * rate) / (100 + rate));
  const cgst = round2(taxTotal / 2);
  const sgst = round2(taxTotal - cgst);
  const base = round2(taxable - taxTotal);
  const roundOff = round2(grand - (base + taxTotal + delivery));
  return { taxable, base, cgst, sgst, taxTotal, roundOff };
}
```
- [ ] **Step 4: Run → PASS.** Add the parity assertion `round2(m.base + m.taxTotal) === m.taxable`.
- [ ] **Step 5: Commit** `feat(lib): TS port of billMath for screen/bill parity`

## Task 4 — Public tax config action

**Files:** `src/app/actions/restaurantProfileActions.ts` (imports :1-7; add after `getRestaurantProfile`)

- [ ] **Step 1: Imports** — add `headers` (next/headers), `getClientIp` (@/lib/clientIp), `rateLimit` (@/lib/rateLimit).
- [ ] **Step 2: Implement** (degrades to `{taxEnabled:false,gstRate:5}` on any failure — never breaks checkout):
```ts
export async function getPublicCheckoutConfig(): Promise<{
  success: boolean; data?: { taxEnabled: boolean; gstRate: number }; error?: string;
}> {
  const fallback = { taxEnabled: false, gstRate: 5 };
  try {
    const ip = getClientIp(await headers());
    if (!rateLimit(`checkout_config_${ip}`, 30).allowed) {
      return { success: false, error: 'Too many requests — slow down.' };
    }
    const tenantId = await getDeploymentTenantId();
    if (!tenantId) return { success: true, data: fallback };
    const { data, error } = await supabaseAdmin
      .from('restaurant_profile').select('tax_enabled, gst_rate')
      .eq('restaurant_id', tenantId).maybeSingle();
    if (error) { logger.error('getPublicCheckoutConfig read failed:', error); return { success: true, data: fallback }; }
    return { success: true, data: { taxEnabled: data?.tax_enabled ?? false, gstRate: Number(data?.gst_rate ?? 5) } };
  } catch (err) {
    logger.error('getPublicCheckoutConfig failed:', err);
    return { success: true, data: fallback };
  }
}
```
- [ ] **Step 3: Test** in `src/tests/unit/actions/restaurantProfileActions.test.ts` (already mocks `next/headers`): shape + fallback when no profile row + fallback on query error.
- [ ] **Step 4: Commit** `feat(actions): public getPublicCheckoutConfig for checkout tax display`

## Task 5 — Bill Details component (bill-parity rows)

**Files:** create `src/components/BillDetails.tsx`

- [ ] **Step 1: Implement** (presentational; native `<details>` keeps rows in the DOM for tests; 2-dp money; labels copied from `bill.js`):
```tsx
"use client";
import { Receipt } from 'lucide-react';
import { computeBillMath, round2 } from '@/lib/billMath';

interface Props {
  itemsSubtotal: number; discountAmount: number; deliveryFee: number;
  totalAmount: number; taxEnabled: boolean; gstRate: number;
}
const rupee = (n: number) => `₹${Math.abs(n).toFixed(2)}`;

export default function BillDetails({ itemsSubtotal, discountAmount, deliveryFee, totalAmount, taxEnabled, gstRate }: Props) {
  const m = computeBillMath({ itemsSubtotal, discountAmount, deliveryFee, totalAmount, taxEnabled, gstRate });
  const rate = gstRate > 0 ? gstRate : 5;
  return (
    <details className="bg-white rounded-bento border-2 border-slate-100 shadow-md" data-testid="bill-details" open>
      <summary className="flex items-center justify-between p-4 sm:p-6 cursor-pointer font-bold text-slate-900">
        <span className="flex items-center gap-2"><Receipt size={18} className="text-primary" />Bill Details</span>
        <span className="text-lg font-black">₹{totalAmount.toFixed(2)}</span>
      </summary>
      <div className="px-4 sm:px-6 pb-4 space-y-2 text-sm font-bold text-slate-600">
        <Row label="Sub Total" value={rupee(round2(itemsSubtotal))} />
        {discountAmount > 0 && <Row label="Discount" value={`-${rupee(discountAmount)}`} green />}
        {taxEnabled && <Row label="Taxable Value" value={rupee(m.taxable)} />}
        {taxEnabled && m.taxTotal > 0 && (
          <>
            <Row label={`CGST ${rate / 2}%`} value={rupee(m.cgst)} />
            <Row label={`SGST ${rate / 2}%`} value={rupee(m.sgst)} />
          </>
        )}
        {deliveryFee > 0 && <Row label="Delivery Fee" value={rupee(deliveryFee)} />}
        {m.roundOff !== 0 && <Row label="Round off" value={`${m.roundOff > 0 ? '+' : '-'}${rupee(m.roundOff)}`} />}
        {taxEnabled && <p className="text-[11px] font-medium text-slate-400">Prices include GST</p>}
        <div className="border-t-2 border-slate-100 pt-3 flex justify-between text-lg font-black text-gray-900">
          <span>GRAND TOTAL</span><span>₹{totalAmount.toFixed(2)}</span>
        </div>
      </div>
    </details>
  );
}
function Row({ label, value, green }: { label: string; value: string; green?: boolean }) {
  return <div className={`flex justify-between ${green ? 'text-green-600' : ''}`}><span>{label}</span><span>{value}</span></div>;
}
```
> `<details ... open>` renders expanded but never blocks DOM queries; the CSS chevron can be styled later. Keeping rows always in the DOM protects existing tests.

- [ ] **Step 2: Test** — collapsed summary shows the total; with `taxEnabled` the rows include `Taxable Value`, `CGST 2.5%`, `SGST 2.5%` = `11.41`/`11.40` for 479; absent when `taxEnabled:false`.
- [ ] **Step 3: Commit** `feat(checkout): BillDetails component mirroring the printed bill`

## Task 6 — Wire into CheckoutForm

**Files:** `src/components/CheckoutForm.tsx` (state near :152-159; effect after :173; replace Order Summary :1132-1194)

- [ ] **Step 1: State + mount fetch** (same shape as `paymentCfg`):
```ts
import { getPublicCheckoutConfig } from '@/app/actions/restaurantProfileActions';
const [taxCfg, setTaxCfg] = useState({ taxEnabled: false, gstRate: 5 });
useEffect(() => {
  let cancelled = false;
  getPublicCheckoutConfig()
    .then((res) => { if (!cancelled && res.success && res.data) setTaxCfg(res.data); })
    .catch(() => {});
  return () => { cancelled = true; };
}, []);
```
- [ ] **Step 2: Replace the Order Summary section (1132-1194)** with:
```tsx
<BillDetails
  itemsSubtotal={totalPrice}
  discountAmount={offerResult.discountAmount}
  deliveryFee={offerResult.finalDeliveryFee}
  totalAmount={offerResult.finalTotal}
  taxEnabled={taxCfg.taxEnabled}
  gstRate={taxCfg.gstRate}
/>
```
**Do not** touch `applyOffers`, pricing, or the price-confirm modal (`:150`, `:809-905`, `:1274`).
- [ ] **Step 3: Component test** — see VC-3 / VC-4.
- [ ] **Step 4: Verify** `npm run lint && npx vitest run src/tests/unit/components/CheckoutForm.tax.test.tsx src/tests/unit/components/CheckoutForm.test.tsx src/tests/unit/components/checkoutform-regression.test.ts`
- [ ] **Step 5: Commit** `feat(checkout): bill-parity Bill Details with inclusive GST; hide via tax_enabled`

---

## Verification Criteria (Goal Session)

These are the **success criteria** for the goal. Each is *behavioral evidence*, not a lint pass. A task is "done" only when its VC produces the stated observable output. Record the raw output as evidence.

### VC-1 — Bill prints the correct payment line (real `buildBill`, stub printer)
- **Behavior:** `buildBill` labels the payment line from the DTO, not a constant.
- **How:** `npx vitest run src/tests/unit/printer/electronPrint.test.ts`
- **Pass:** the `cod` stub's call array contains `println:Pay on Delivery` **and not** `println:Paid Online` **and not** `println:PAID`; the `online` stub contains `println:Paid Online`.
- **Evidence:** test name + green result.

### VC-2 — Screen math === printer math (cross-module parity)
- **Behavior:** the TS port produces byte-identical numbers to the real CommonJS `billMath.js` the printer uses.
- **How:** `src/tests/unit/lib/billMath.test.ts` imports **both** `@/lib/billMath` and `../../../../electron/printer/billMath.js` and asserts `computeBillMath(inputs)` deep-equals the CJS result for every vector: `(479,0,20,499,true,5)`, `(399,49,20,370,true,5)`, `(479,0,20,499,false,5)`, `(112,0,0,112,true,12)`.
- **Pass:** all four vectors match on `{taxable,base,cgst,sgst,taxTotal,roundOff}`; `round2(base+taxTotal) === taxable`.
- **Evidence:** green cross-check test.
- **Why it matters:** this is the guarantee that "compatible with the printed bill" is real, not asserted.

### VC-3 — Checkout renders the bill's tax rows from real config (on/off)
- **Behavior:** with `tax_enabled` on, the checkout shows the same taxable/GST numbers the bill will print; with it off, no tax rows.
- **How:** `src/tests/unit/components/CheckoutForm.tax.test.tsx` — render the real `CheckoutForm` (jsdom) with `useCart` at subtotal `479`, delivery `20`, total `499`, and `restaurantProfileActions.getPublicCheckoutConfig` mocked.
- **Pass (on):** DOM contains `Taxable Value` + `479.00`, `CGST 2.5%` + `11.41`, `SGST 2.5%` + `11.40`, `GRAND TOTAL` + `499.00`, and the text `Prices include GST`.
- **Pass (off):** none of `Taxable Value` / `CGST` / `SGST` appear; `GRAND TOTAL` + `499.00` still appears.
- **Evidence:** `screen.getByText(...)` assertions green.

### VC-4 — Screen total equals the printer's grand-total line (end-to-end parity)
- **Behavior:** for one fixed order, the number the customer sees equals the number `bill.js` prints.
- **How:** in the same test file, build the bill with a stub printer for the vector in VC-3 (`itemsSubtotal 479, discount 0, deliveryFee 20, totalAmount 499, taxEnabled true, gstRate 5`) and extract the `println:` line containing `GRAND TOTAL`.
- **Pass:** that line contains `Rs. 499.00`; and the React-rendered `GRAND TOTAL` shows `₹499.00` (same magnitude, `499`).
- **Evidence:** both extracted strings printed in the assertion message.

### VC-5 — COD button visibility follows the flag (real UI)
- **Behavior:** prod (flag unset) offers no COD; test builds can enable it.
- **How:** `CheckoutForm.tax.test.tsx`:
  - `vi.resetModules(); vi.stubEnv('NEXT_PUBLIC_ENABLE_COD', '')` → dynamic `import('@/components/CheckoutForm')` → render → query `screen.queryByText('Cash on Delivery')`.
  - then `vi.resetModules(); vi.stubEnv('NEXT_PUBLIC_ENABLE_COD', 'true')` → re-import → render → query again.
- **Pass:** absent when unset; present when `'true'`.
- **Evidence:** the two query results.
- **Note:** the flag is a module-top const, so `vi.resetModules()` + fresh dynamic import is required between cases.

### VC-6 — `getPublicCheckoutConfig` never breaks checkout (degradation)
- **Behavior:** a missing row, a DB error, or a thrown `headers()` all yield safe defaults instead of a rejected promise.
- **How:** `src/tests/unit/actions/restaurantProfileActions.test.ts`.
- **Pass:** row `{tax_enabled:true, gst_rate:12}` → `{success:true,data:{taxEnabled:true,gstRate:12}}`; no row → `{success:true,data:{taxEnabled:false,gstRate:5}}`; query error → `{success:true,data:{taxEnabled:false,gstRate:5}}`.
- **Evidence:** green assertions.

### VC-7 — Display-only guarantee (no pricing regression)
- **Behavior:** the change alters no total, offer, or order logic.
- **How:** `npx vitest run src/tests/unit/components/CheckoutForm.test.tsx src/tests/unit/components/CheckoutForm.journeys.test.tsx src/tests/unit/offers` (or the offers test path) + `git diff --stat`.
- **Pass:** all pre-existing tests green; `git diff` touches **none** of `orderActions.ts`, `offers.ts`, `pricing.ts`, `razorpay.ts`, `kot.js`, or auth files.
- **Evidence:** diff stat + green suite.

### Gate (must all be true to mark the goal complete)
- VC-1 … VC-7 evidence captured.
- `npm run lint && npm run test && npm run build` all green (Tier 3).
- No restaurant-specific values introduced (tax data flows through `restaurant_profile`).

---

## Goal-Session Handoff

**Objective (for `set_goal`):** Implement the two billing follow-ups in `docs/handoffs/2026-10-18-billing-followups.md` per this plan: fix the printed-bill payment line, gate COD behind `NEXT_PUBLIC_ENABLE_COD`, and add a bill-parity "Bill Details" tax display to the checkout.

**Success criteria:** VC-1 through VC-7 (above), each backed by captured command output.

**Constraints:**
- Display-only. TS strict, no `any`. Server Actions return `{ success, data?, error? }`.
- Do **not** touch: `src/app/actions/orderActions.ts`, `src/lib/offers.ts`, `src/lib/pricing.ts`, `src/lib/razorpay.ts`, auth code, `electron/printer/kot.js`.
- No restaurant-specific values in code/tests; everything flows through `restaurant_profile`.
- Do not import `electron/printer/billMath.js` into the Next bundle (separate TS port).

**Suggested order:** Task 1 → Task 2 → Task 3 → Task 4 → Task 5 → Task 6, running the relevant VC after each and the full gate at the end.

**Verification tiers (AGENTS.md):** Tier 1 per task (`npm run lint` + touched vitest files); Tier 2 after Task 6 (+ `npm run build`); Tier 3 at close (`npm run lint && npm run test && npm run build`).
