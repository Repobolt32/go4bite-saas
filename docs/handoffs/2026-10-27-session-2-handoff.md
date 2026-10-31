# Handoff — GST-Exclusive Billing, Cancel Button, Ratings Consolidation (Session 2)

**Date**: 2026-10-27  
**Source Plan**: `docs/handoffs/2026-10-27-gst-exclusive-implementation-plan.md`  
**Verification Criteria**: `docs/handoffs/2026-10-27-verification-criteria.md`  
**Status**: Session 1 complete & verified; ready to resume in Session 2.

---

## 1. What was Completed in Session 1 (All passing & verified)

1. **GST Formula Core**:
   - `src/lib/billMath.ts` & `electron/printer/billMath.js`: Exclusive formula implemented (`taxable = subtotal - discount`, `tax = taxable * rate / 100`, `total = base + tax + delivery`).
   - Verified: `src/tests/unit/lib/billMath.test.ts` (9/9 pass).

2. **Cancellation Math**:
   - `src/lib/cancellation.ts`: Exclusive mode for Stage 2 (refunds `taxable + taxTotal`) and Stage 3 (refunds `taxable`); legacy inclusive fallback preserved.
   - Verified: `src/tests/unit/cancellation.test.ts` (17/17 pass).

3. **Cart & Bill Breakdown UI**:
   - `src/components/BillDetails.tsx`: Displays added GST line labeled `GST (${gstRate}%)`, microcopy `GST is added at checkout`, total renders `m.total`.
   - Verified: `src/tests/unit/components/BillDetails.test.tsx` (3/3 pass).

4. **Checkout UI & Money Wiring**:
   - `src/components/CheckoutForm.tsx`: Derives `payableTotal` from `computeBillMath` on `applyOffers` + `taxCfg`; replaced all 8 money usage sites.
   - `src/components/CheckoutSummary.tsx` & `src/app/checkout/page.tsx`: Summary computes identical bill with tax config.
   - Verified: `src/tests/unit/components/CheckoutForm.tax.test.tsx` (4/4 pass).

5. **Thermal Printer & Print Actions**:
   - `src/types/print.ts`: Added optional `taxAmount` and `taxRate` to `PrintDTO`.
   - `electron/printer/bill.js`: Reads `dto.taxAmount`/`dto.taxRate`. Prints exclusive tax invoice if `taxAmount > 0`; prints `RECEIPT` without tax rows if `taxAmount = 0` (legacy order GST-19).
   - `src/app/actions/printActions.ts`: Selects `tax_amount` and `tax_rate` and passes into `PrintDTO`.
   - Verified: `src/tests/unit/printer/electronPrint.test.ts` (14/14 pass) and `src/tests/unit/billingVc.test.tsx` (15/15 pass).

6. **Database Schema & RPC Migration**:
   - `src/types/database.types.ts`: Added `tax_amount` and `tax_rate` to `orders` Row, Insert, and Update types.
   - `supabase/migrations/20261027000000_orders_tax_amount.sql`: Created. Adds `tax_amount NUMERIC(10,2) NOT NULL DEFAULT 0` and `tax_rate NUMERIC(5,2) NOT NULL DEFAULT 0`. Replaces `create_order_with_items` RPC to include `+ v_tax` in `v_expected` and stores `tax_amount` and `tax_rate`.
   - `scripts/apply_migrations.mjs`: Appended migration to `files` array.
   - Verified: `src/tests/unit/migrations/runnerCoverage.test.ts` (4/4 pass).

7. **Server-Side Pricing & Creation**:
   - `src/app/actions/orderActions.ts`:
     - `computeOrderPricing(input, restaurantId)`: Fetches `restaurant_profile.tax_enabled, gst_rate` concurrently with other config; calculates exclusive tax via `computeBillMath`; returns `taxAmount, taxRate, taxEnabled`. Fails if profile read errors (GST-13). Disables tax if tenant or profile row missing (GST-11/12).
     - `quoteOrder`: Resolves tenant ID and passes to `computeOrderPricing`, returns `tax_amount, tax_rate` in data.
     - `createOrder`: Stores `tax_amount` and `tax_rate` in `orderData`.
     - `cancelOrder`: Selects `tax_amount, tax_rate`. Uses stored tax when `storedTaxAmount > 0` (`taxMode: 'exclusive'`); falls back to profile query only for legacy rows with `tax_amount = 0` (`taxMode: 'inclusive'`).
   - Verified: `src/tests/unit/actions/orderActions.test.ts` (84/84 pass) and `src/tests/unit/actions/orderActions.quote.test.ts` (7/7 pass).
   - Verified: `npm run lint` → 0 errors.

---

## 2. Exactly What Remains to be Done in Session 2

### Workstream A: Cancellation Callers & Tracking Display (GST Items 10, 12, 13)
1. **`src/app/actions/trackActions.ts`**:
   - In `buildCancelPreview`: Read `order.tax_amount` and `order.tax_rate`. If `storedTaxAmount > 0`, set `taxMode: 'exclusive'`, `taxEnabled: true`, `gstRate: storedTaxRate`. If `storedTaxAmount === 0`, set `taxMode: 'inclusive'` and query live profile if `stage >= 2`. Pass `taxMode` to `computeCancellationRefund`.
   - In `getCancelPreview` (line 142), `getOrderById` (line 233), and `getOrderTrackingData` (line 353): add `tax_amount, tax_rate` to the `.select(...)` string.
2. **`src/app/actions/adminActions.ts`**:
   - In `updateOrderStatus` (around line 114 and 160): add `tax_amount, tax_rate` to `.select(...)`. When `status === 'cancelled'`, apply the same stored-tax check (`taxMode: 'exclusive'` if `storedTaxAmount > 0`, fallback to profile if 0).
3. **`src/app/track/order/[id]/page.tsx`**:
   - In order summary display: render a GST line `GST (${order.tax_rate}%)` when `Number(order.tax_amount ?? 0) > 0`. Grand total renders stored `order.total_amount`.
4. **`src/components/admin/RestaurantInfoForm.tsx`**:
   - Update GST toggle label to `Add GST at checkout`. Help text explains GST is charged on top of menu prices and that rate changes affect new orders only (GST-20).

### Workstream B: Visible Cancel Button on Tracking Page (§3 Items 1–3)
1. **`src/components/TrackerSheet.tsx`**:
   - Add prop `requestExpandSignal?: number`.
   - Use a ref `lastSignalRef = useRef(requestExpandSignal)` to prevent expanding on initial mount.
   - In a `useEffect`, when `requestExpandSignal` increments, call `setExpanded(true)`.
2. **`src/components/OrderTracker.tsx`**:
   - Add prop `onRequestExpandSheet?: () => void`.
   - In `mapLayerContent` (around line 360-404), render a floating red `Cancel Order` button when:
     `canRenderMap && onCancel && CANCELLABLE_STATUSES.includes(status) && !showCancelConfirm`
   - Attributes: `data-testid="floating-cancel-button"`, `aria-label="Cancel Order"`, minimum 44x44px touch target, `pointer-events-auto`, `z-20`, positioned over the map (e.g. `top-24 left-4`, opposite the recenter button).
   - On click: call `onRefreshPreview?.()`, `setShowCancelConfirm(true)`, and `onRequestExpandSheet?.()`.
3. **`src/app/track/order/[id]/page.tsx`**:
   - Maintain an `expandSignal` state counter: `const [expandSignal, setExpandSignal] = useState(0);`
   - Pass `requestExpandSignal={expandSignal}` to `TrackerSheet`.
   - Pass `onRequestExpandSheet={() => setExpandSignal(n => n + 1)}` to `OrderTracker`.
4. **Create `src/tests/unit/OrderTracker.test.tsx`**:
   - Test CAN-1..10 criteria: floating button renders for cancellable statuses; hidden for delivered/cancelled; hidden when confirmation modal is already open; accessible name and click triggers preview refresh + sheet expansion + confirmation panel.

### Workstream C: Ratings Consolidation into Menu Editor (§7 Items 1–7)
1. **`src/app/admin/menu/page.tsx`**:
   - Fetch `getDishRatingBreakdown()` and `rating_display_threshold` from `app_settings`.
   - Pass `ratingBreakdown` and `ratingThreshold` props into `MenuManagementClient`.
2. **`src/components/admin/MenuManagementClient.tsx`**:
   - Import and render `DishRatingsPanel` inside the Menu Management page (e.g. as a Ratings section or tab after action cards, before category list).
3. **`src/app/admin/layout.tsx`**:
   - Remove the `Ratings` navigation item from the sidebar navigation array (`adminNavItems`). Remove unused `Star` lucide icon import if no longer needed.
4. **`src/app/actions/ratingActions.ts`**:
   - Update `revalidatePath('/admin/ratings')` to `revalidatePath('/admin/menu')`.
5. **`src/app/admin/ratings/page.tsx`**:
   - Replace with server redirect (`redirect('/admin/menu#ratings')`) so old bookmarks do not 404 (and no files deleted).
6. **Tests**:
   - Check `src/tests/unit/components/DishRatingsPanel.test.tsx` and ensure it passes.

### Workstream D: Test Expectation Updates & Final Gates
1. **`src/tests/unit/actions/orderLifecycle.test.ts`**:
   - Update Stage 3 cancellation expectation for ₹200 food from `190.48` to `200` for new orders (or ensure legacy order test uses `tax_amount = 0`).
2. **Run Final Gates in Order**:
   - Gate 1: `npm run lint` → must exit 0.
   - Gate 2: Targeted Vitest suite:
     ```bash
     npx vitest run src/tests/unit/lib/billMath.test.ts src/tests/unit/components/BillDetails.test.tsx src/tests/unit/components/CheckoutForm.tax.test.tsx src/tests/unit/billingVc.test.tsx src/tests/unit/cancellation.test.ts src/tests/unit/actions/orderActions.test.ts src/tests/unit/actions/orderActions.quote.test.ts src/tests/unit/printer/electronPrint.test.ts src/tests/unit/actions/orderLifecycle.test.ts src/tests/unit/OrderTracker.test.tsx src/tests/unit/migrations/runnerCoverage.test.ts
     ```
     All 11 suites must pass.
   - Gate 3: `npm run build` → must exit 0.
   - Gate 4: ONLY after Gates 1–3 pass: `node scripts/apply_migrations.mjs`.

---

## 3. Recommended Skills for Next Agent
- `frontend-design` & `responsive-design`: for `OrderTracker.tsx` floating button styling and `DishRatingsPanel` placement.
- `clean-code`: maintain strict TypeScript with no `any` and concise error handling.
- `verification-before-completion`: ensure all gates pass with real command output.

---

## 4. Prompt to Start Next Session

Copy and paste this prompt to start the next session:

```text
/goal Goal: Resume and complete the remaining workstreams from docs/handoffs/2026-10-27-session-2-handoff.md.

Specifically:
1. Complete trackActions.ts & adminActions.ts cancellation stored-tax wiring.
2. Complete track/order/[id]/page.tsx stored GST row display & RestaurantInfoForm.tsx label.
3. Complete Visible Cancel Button (§3 in implementation plan: TrackerSheet.tsx, OrderTracker.tsx, track/order/[id]/page.tsx, and new test src/tests/unit/OrderTracker.test.tsx).
4. Complete Ratings Consolidation (§7 in implementation plan: admin/menu/page.tsx, MenuManagementClient.tsx, admin/layout.tsx, ratingActions.ts, admin/ratings/page.tsx redirect).
5. Update orderLifecycle.test.ts if needed.
6. Verify against all gates:
   - npm run lint
   - npx vitest run src/tests/unit/lib/billMath.test.ts src/tests/unit/components/BillDetails.test.tsx src/tests/unit/components/CheckoutForm.tax.test.tsx src/tests/unit/billingVc.test.tsx src/tests/unit/cancellation.test.ts src/tests/unit/actions/orderActions.test.ts src/tests/unit/actions/orderActions.quote.test.ts src/tests/unit/printer/electronPrint.test.ts src/tests/unit/actions/orderLifecycle.test.ts src/tests/unit/OrderTracker.test.tsx src/tests/unit/migrations/runnerCoverage.test.ts
   - npm run build
   - node scripts/apply_migrations.mjs (only after 1-3 pass)

Constraints: TS strict mode (no any), Server Actions return {success, data?, error?}, no restaurant-specific values, do not touch unrelated uncommitted changes in git status.
```
