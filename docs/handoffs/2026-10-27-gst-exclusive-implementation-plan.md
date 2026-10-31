# GST-Exclusive Billing + Visible Cancel Button — Implementation Plan

Date: 2026-10-27
Source handoff: `docs/handoffs/2026-10-27-gst-exclusive-billing.md`
Status: approved, implementation queued

## 0. Assumptions

- The price increase is accepted: a ₹320 menu item now costs ₹336 before delivery at 5% GST.
- The cancel button may live as a floating overlay on the tracking map in addition to the
  existing cancel panel inside the tracker sheet.
- Working-tree changes from the R-7/refund work are unrelated and must stay untouched.

## 1. Findings

### GST billing

- Current model is inclusive: `src/lib/billMath.ts:62` uses
  `taxable * rate / (100 + rate)` and `base = taxable - taxTotal`.
- Server total has no tax: `src/app/actions/orderActions.ts:285-290`, and the RPC in
  `supabase/migrations/20260930000000_orders_restaurant_id.sql` recomputes
  `line_sum + delivery - discount`.
- `orders` has no `tax_amount` / `tax_rate` columns.
- Tracking, printing, and cancellation all read the live `restaurant_profile` instead of
  order-stored tax, so a rate change would rewrite history.
- Checkout has 8 `offerResult.finalTotal` money call sites in
  `src/components/CheckoutForm.tsx`; `CheckoutSummary` has no tax wiring.
- `computeBillMath` is mirrored in `electron/printer/billMath.js` with a parity test.

### Cancel button

- The customer cancel UI exists in `src/components/OrderTracker.tsx:708-872`, but it sits at
  the bottom of the tracker sheet, which is collapsed to a 34vh peek on load
  (`src/components/TrackerSheet.tsx`). It is therefore not visible on the page/map.
- `OrderTracker.mapLayerContent` (`OrderTracker.tsx:360-404`) already renders floating
  controls over the portalled map and is the right hook for a map-resident button.
- `LiveRiderMap` has no slots and does not need to change.
- The page owns the cancel mutation and preview refresh
  (`src/app/track/order/[id]/page.tsx:164-183`), and `TrackerSheet` owns expansion.

## 2. GST-exclusive billing workstream

| # | File | Change |
|---|------|--------|
| 1 | `src/lib/billMath.ts`, `electron/printer/billMath.js` | Exclusive formula: `taxable = subtotal - discount`; `tax = taxable * rate / 100`; `base = taxable`; `total = base + tax + delivery`; make `totalAmount` optional; add `total` to `BillMath`; keep `round2`, `toPaise`, `fromPaise`. |
| 2 | `src/lib/cancellation.ts` | Add an `exclusive` mode. Stage 2 refunds `taxable + taxTotal`; stage 3 refunds `taxable`. Legacy orders (`tax_amount = 0`) keep the old inclusive calc so they are not over-refunded. |
| 3 | `src/components/BillDetails.tsx` | GST becomes an added line labeled with the rate; microcopy becomes `GST is added at checkout`; grand total renders `m.total`; `totalAmount` optional, used only for round-off reconciliation. |
| 4 | `src/components/CheckoutForm.tsx` | Derive `bill` and `payableTotal` from `applyOffers` + tax config. Replace every money use of `offerResult.finalTotal`: payload, idempotency fingerprint, quote/price-confirm comparisons, Razorpay amount, COD confirmation, pay button label, `BillDetails` total. Pass tax config up for the summary. |
| 5 | `src/components/CheckoutSummary.tsx`, `src/app/checkout/page.tsx` | Summary computes the same bill from `offerResult` + tax config and shows subtotal, discount, `GST (x%)`, delivery, and total payable. |
| 6 | `src/app/actions/orderActions.ts` | `computeOrderPricing(input, restaurantId)` reads `restaurant_profile.tax_enabled/gst_rate`; no tenant or missing row → tax disabled; read error → fail the order. Compute tax after offers via `computeBillMath`; return `taxAmount`, `taxRate`, `taxEnabled`; `serverTotal` becomes tax-inclusive. `quoteOrder` resolves the tenant too. Store `tax_amount` and `tax_rate` in `orderData`. |
| 7 | New `supabase/migrations/20261027000000_orders_tax_amount.sql` | Add `tax_amount NUMERIC(10,2) NOT NULL DEFAULT 0` and `tax_rate NUMERIC(5,2) NOT NULL DEFAULT 0`; replace `create_order_with_items` with `v_tax` included in `v_expected` and in the insert, preserving HUNT-004, idempotency, tenant stamping, `search_path`, revoke/grant. |
| 8 | `scripts/apply_migrations.mjs` | Append the new migration to the allowlist (runner coverage gate). |
| 9 | `src/types/database.types.ts` | Add `tax_amount` / `tax_rate` to `orders` Row/Insert/Update. |
| 10 | `src/app/actions/trackActions.ts`, `src/app/track/order/[id]/page.tsx` | Select `tax_amount` / `tax_rate` in tracking and order lookups; show a stored GST row when `tax_amount > 0`; keep `order.total_amount` as the total. Never recompute historical tax from the current profile. |
| 11 | `src/types/print.ts`, `src/app/actions/printActions.ts`, `electron/printer/bill.js` | Add `taxAmount` / `taxRate` to `PrintDTO`; select stored columns; print taxable value and CGST/SGST from stored tax; historical orders (`tax_amount = 0`) print no tax lines and keep the stored grand total. |
| 12 | Cancellation callers: `orderActions.ts`, `trackActions.ts`, `adminActions.ts` | Select stored `tax_amount` / `tax_rate`; use stored tax for new orders; fall back to the live profile only for legacy rows. |
| 13 | `src/components/admin/RestaurantInfoForm.tsx` | Label `Add GST at checkout`; help text makes clear GST is charged on top of menu prices and that rate changes affect new orders only. |

## 3. Visible cancel button workstream

1. `src/components/TrackerSheet.tsx`
   - Add a `requestExpandSignal?: number` prop, guarded by a ref so the initial render does
     not force expansion. When the signal increments, set `expanded` to true.

2. `src/components/OrderTracker.tsx`
   - Add `onRequestExpandSheet?: () => void`.
   - Render a floating red `Cancel Order` pill in `mapLayerContent` when
     `onCancel && CANCELLABLE_STATUSES.includes(status) && !showCancelConfirm`.
   - Position it over the map (opposite the recenter control), `pointer-events-auto`,
     `z-20`, with the existing font/countdown conventions.
   - Click: `onRefreshPreview?.()`, `setShowCancelConfirm(true)`,
     `onRequestExpandSheet?.()`.
   - Reuse the existing confirm panel, refund preview strings, and test IDs.

3. `src/app/track/order/[id]/page.tsx`
   - Hold an expand-signal counter.
   - Pass it to `TrackerSheet` as `requestExpandSignal`.
   - Pass `onRequestExpandSheet={() => setExpandSignal((n) => n + 1)}` to `OrderTracker`.

## 4. Tests to update/add

Existing inclusive expectations that change:

- `src/tests/unit/lib/billMath.test.ts`
  - 479 @ 5%: tax 23.95, base 479, total 522.95 with ₹20 delivery.
  - 350 after discount: tax 17.50.
  - 112 @ 12%: tax 13.44.
  - Keep TS/CJS parity.
- `src/tests/unit/printer/electronPrint.test.ts`
  - Update inclusive split expectations; add an explicit exclusive-tax bill test.
- `src/tests/unit/components/BillDetails.test.tsx`
  - New GST amount, added-line microcopy, new grand total.
- `src/tests/unit/billingVc.test.tsx`
  - VC-G1/G3/G4 totals and tax values; VC-G2 taxes-off total unchanged.
- `src/tests/unit/components/CheckoutForm.tax.test.tsx`
  - New tax and total; new microcopy; screen/paper parity.
- `src/tests/unit/cancellation.test.ts`
  - Exclusive stage 2/3 expectations; add a legacy inclusive-order case.
- `src/tests/unit/actions/orderLifecycle.test.ts`
  - Stage-3 refund for ₹200 food at 5% changes from `190.48` to `200` for a new order.
- `src/tests/unit/actions/orderActions.test.ts`
  - Default `restaurant_profile` mock (`maybeSingle` → null) so tax stays off in existing
    tests; add a tax-enabled create-order test asserting `tax_amount`, `tax_rate`, and the
    final RPC total.
- `src/tests/unit/actions/orderActions.quote.test.ts`
  - Tenant null keeps current totals; add tax-enabled quote coverage.
- `src/tests/integration/order-total-guard.test.ts`
  - Keep the zero-tax case; add a tax-inclusive case.
- `src/tests/unit/migrations/runnerCoverage.test.ts`
  - Covered automatically once the migration is in the allowlist.
- New migration-level test:
  - columns exist, RPC has `+ v_tax`, inserts both tax columns, revoke/grant preserved.

New cancel UI tests:

- Floating `Cancel Order` button visible for cancellable statuses and hidden for
  `delivered`/`cancelled`.
- Click opens the existing confirm panel and calls `onRequestExpandSheet`.
- Page test verifies the expand signal wiring (optional if component coverage is enough).

No restaurant-specific values in code, migrations, or tests.

## 5. Verification

1. `npm run lint`
2. Targeted Vitest:
   `npx vitest run src/tests/unit/lib/billMath.test.ts src/tests/unit/components/BillDetails.test.tsx src/tests/unit/components/CheckoutForm.tax.test.tsx src/tests/unit/billingVc.test.tsx src/tests/unit/cancellation.test.ts src/tests/unit/actions/orderActions.test.ts src/tests/unit/actions/orderActions.quote.test.ts src/tests/unit/printer/electronPrint.test.ts src/tests/unit/OrderTracker.test.tsx src/tests/unit/actions/orderLifecycle.test.ts src/tests/unit/migrations/runnerCoverage.test.ts`
3. `npm run build`
4. Apply the migration only after code and tests pass.
5. Manual check with COD and test Razorpay orders: subtotal, GST line, delivery, total,
   stored `tax_amount` / `tax_rate` / `total_amount`, printed bill, tracking page.
6. Manual cancel check: floating button visible on the map, opens the confirm panel,
   cancel succeeds, refund preview matches stage.

## 6. Risks

- Legacy inclusive orders must be detected by stored `tax_amount = 0`, not by the current
  profile, or stage 2/3 refunds are inflated by GST.
- Client/server tax config can diverge briefly; the price-confirm modal catches it and the
  server stays authoritative.
- Historical printed bills cannot be reconstructed if `tax_amount` is zero; they print no
  tax lines and keep the stored total.
- Rounding stays at exact paise with two-decimal display; no nearest-rupee rounding.

## 7. Ratings consolidation (separate change)

Goal: remove the standalone Ratings destination and surface the same data inside the
Menu Editor.

Findings:

- Standalone route: `src/app/admin/ratings/page.tsx` (server component).
- Panel: `src/components/admin/DishRatingsPanel.tsx`.
- Nav entry: `src/app/admin/layout.tsx:26` (Star import) and `:361`
  (`{ name: 'Ratings', icon: Star, href: '/admin/ratings' }`).
- Data: `getDishRatingBreakdown()` in `src/app/actions/ratingActions.ts:204-253`;
  threshold from `app_settings.rating_display_threshold`.
- Revalidation: `ratingActions.ts:118` revalidates `/admin/ratings`.
- Menu editor: `src/app/admin/menu/page.tsx` (server fetch) +
  `src/components/admin/MenuManagementClient.tsx` (client UI).
- Tests: `src/tests/unit/components/DishRatingsPanel.test.tsx`,
  `src/tests/unit/actions/dishRatingReads.test.ts`, migration tests (keep).

Plan:

1. Fetch `getDishRatingBreakdown()` and the threshold in `src/app/admin/menu/page.tsx`;
   pass them into `MenuManagementClient`.
2. Render `DishRatingsPanel` inside the menu editor as a Ratings section/tab (after the
   top action cards, before the category list).
3. Remove the `Ratings` item from `admin/layout.tsx`; drop the `Star` import there if
   unused.
4. Retarget `revalidatePath('/admin/ratings')` to `/admin/menu`.
5. Keep `/admin/ratings` as a server redirect to `/admin/menu#ratings` (old bookmarks
   work; avoids deleting a route without explicit confirmation).
6. Update `DishRatingsPanel` test imports/render location; no DB migration needed.
7. No changes to customer rating submission or menu badges.

## 8. Order history by phone — deferred / out of scope

The owner was only exploring the idea; no work is included in this batch.

- Active order tracking stays link/session-based (`/track/order/[id]` + signed
  `customer_session` order capability). The active-order flow must not ask for a phone
  number.
- No phone lookup or history endpoint is added now.
- A future history feature needs a separate approved design with proof of ownership
  (WhatsApp OTP or equivalent) before exposing any order data by phone.
- Existing device-scoped `/track/[phone]` behavior is unchanged.

## 9. Execution order

1. GST-exclusive billing + visible cancel button (current batch).
2. Ratings consolidation into the Menu Editor.
