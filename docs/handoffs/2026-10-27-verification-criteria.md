# Verification Criteria — GST-Exclusive Billing, Cancel Button, Ratings, Order History

Date: 2026-10-27
Status: awaiting approval — no implementation starts until these are accepted
Scope: four workstreams, in execution order
Companion plan: `docs/handoffs/2026-10-27-gst-exclusive-implementation-plan.md`
Source handoff: `docs/handoffs/2026-10-27-gst-exclusive-billing.md`

---

## 0. Global aim

Make every rupee the customer sees, pays, is refunded, and sees printed come from one
consistent bill: menu price + GST + delivery − discount. Make cancellation available
without opening the tracker sheet. Consolidate ratings into the Menu Editor. Defer
phone-based order history until WhatsApp OTP exists, and never expose order history by
phone without proof of ownership.

## 0.1 Global definition of done

| Gate | Pass condition |
|---|---|
| Lint | `npm run lint` exits 0 with no new warnings/errors |
| Unit | Every test listed in each criterion passes |
| Build | `npm run build` exits 0 |
| Regression | No previously passing test fails |
| Data | Migration applies cleanly; existing rows keep `tax_amount = 0`, `tax_rate = 0` |
| Manual | The manual checks in §5 pass on a test order |

## 0.2 Global non-goals

- No platform fee, packaging fee, commission markup, or delivery GST.
- No per-category tax slabs; one restaurant-level rate.
- No change to historical order totals.
- No backfill of historical tax amounts.
- No restaurant-specific values in code, migrations, or tests.
- No phone-based order history without OTP.

---

## 1. GST-exclusive billing

### 1.1 Aim

Menu prices are pre-tax base prices. GST is added visibly at cart/checkout and charged.
Delivery stays separate and untaxed. The customer, Razorpay, COD, the DB, the tracker,
the printer, and refunds all use the same total.

### 1.2 Measured outcomes

Given a ₹320 menu item, 5% GST, ₹45 delivery:

| Line | Expected |
|---|---:|
| Item subtotal | ₹320.00 |
| GST (5%) | ₹16.00 |
| Delivery fee | ₹45.00 |
| Total payable | ₹381.00 |

Given tax disabled (any rate): total = `subtotal − discount + delivery`; GST = ₹0.00.
Given a ₹49 discount on ₹399 food at 5%: taxable = ₹350.00, GST = ₹17.50.
Given 12% GST on ₹112 food: GST = ₹13.44.
Given ₹479 food, 5% GST, ₹20 delivery: taxable ₹479.00, CGST ₹11.98, SGST ₹11.97,
GST total ₹23.95, grand total ₹522.95.

### 1.3 Behaviour criteria

| ID | Given / When / Then |
|---|---|
| GST-1 | Given a menu item priced ₹320, when shown on the menu/cart, then the price displayed is ₹320.00 (no GST added to the card price). |
| GST-2 | Given cart subtotal ₹320, 5% GST, ₹45 delivery, when the cart/checkout summary renders, then it shows Subtotal ₹320.00, GST (5%) ₹16.00, Delivery ₹45.00, Total ₹381.00 as separate lines. |
| GST-3 | Given the same order, when the customer presses pay, then the pay button label shows ₹381.00. |
| GST-4 | Given the same order, when Razorpay is opened, then the Razorpay order amount is 38100 paise. |
| GST-5 | Given the same COD order, when the customer confirms COD, then the confirmation amount is ₹381.00. |
| GST-6 | Given the same order, when `orders` is read, then `total_amount = 381.00`, `tax_amount = 16.00`, `tax_rate = 5.00`. |
| GST-7 | Given `BillDetails`, when tax is enabled, then GST is shown as an added line labeled with the rate and the microcopy is `GST is added at checkout`; `Prices include GST` never renders. |
| GST-8 | Given `BillDetails`, when the grand total renders, then it equals the computed `m.total`, not a separately passed pre-tax total. |
| GST-9 | Given tax disabled, when checkout renders, then no GST line and no GST microcopy appear, and total = subtotal − discount + delivery. |
| GST-10 | Given tax enabled, when the server computes `quoteOrder` or `createOrder`, then tax is calculated on `itemsSubtotal − discountAmount`, delivery is untaxed, and the result matches the client bill. |
| GST-11 | Given no `restaurant_id` (legacy deployment), when pricing runs, then tax is disabled and behavior is unchanged. |
| GST-12 | Given a missing `restaurant_profile` row, when pricing runs, then tax is disabled. |
| GST-13 | Given a `restaurant_profile` read error, when pricing runs, then the quote/order fails with a clear error; no order is created and the customer is not silently undercharged. |
| GST-14 | Given `quoteOrder` and `createOrder` for the same cart, when both run, then both resolve the same tenant and return the same payable total. |
| GST-15 | Given the RPC `create_order_with_items`, when a client tampers with `total_amount`, then the RPC recomputes `line_sum + delivery − discount + tax` and ignores the client total. |
| GST-16 | Given a new tax-enabled order, when the tracking page renders, then a GST row appears using stored `tax_amount` and `tax_rate`; Total Payable equals `orders.total_amount`. |
| GST-17 | Given a legacy order with `tax_amount = 0`, when tracking renders, then no GST row appears and the stored total is unchanged. |
| GST-18 | Given a new tax-enabled order, when printed, then the bill shows Taxable Value (pre-tax base), CGST, SGST, and the same grand total as the screen. |
| GST-19 | Given a legacy order with `tax_amount = 0`, when printed, then no tax lines are printed and the stored grand total is unchanged. |
| GST-20 | Given the admin settings screen, then the toggle reads `Add GST at checkout`, explains GST is charged on top of menu prices, and warns that rate changes affect new orders only. |
| GST-21 | Given the existing migration runner, then the new migration is in the allowlist and runner coverage passes. |

### 1.4 Refund criteria (money-critical)

Given a new exclusive order with ₹200 food, ₹40 delivery, 5% GST (total ₹250):

| Stage | Meaning | Expected refund |
|---|---|---:|
| 0 | free window | ₹250.00 |
| 1 | after window, no rider (₹30 fee) | ₹220.00 |
| 2 | rider assigned, not picked up | ₹210.00 (food + GST) |
| 3 | picked up | ₹200.00 (food excl. GST) |

| ID | Given / When / Then |
|---|---|
| GST-22 | Given a new order with stored `tax_amount > 0`, when stage 2 or 3 cancellation runs, then the exclusive refund table above applies. |
| GST-23 | Given a legacy inclusive order (`tax_amount = 0`, 5% profile, ₹200 food, ₹40 delivery, ₹240 total), when stage 2 runs, then refund = ₹200.00; stage 3 refund = ₹190.48. Legacy orders must not be treated as pre-tax. |
| GST-24 | Given tax disabled, when any stage runs, then GST is zero and refunds equal the old non-tax behavior. |
| GST-25 | Given a new order, when an admin changes the GST rate later, then that order's cancellation preview, stored refund, tracking GST, and printed tax use the stored rate, not the new profile rate. |

### 1.5 Failure criteria (must not happen)

- `orders.total_amount` changes by exactly 0 after a profile rate change for existing orders.
- Any path charges GST on delivery.
- Any path adds a fee not listed in §1.2.
- Any path silently treats a legacy inclusive order as exclusive.
- The client and server totals differ by more than ₹0.01 for the same cart/config.
- A profile read error creates an order with tax silently set to zero.

---

## 2. Visible cancel button on the tracking page

### 2.1 Aim

A customer on `/track/order/[id]` can see and start a cancellation without first knowing
that the tracker sheet can be dragged open.

### 2.2 Behaviour criteria

| ID | Given / When / Then |
|---|---|
| CAN-1 | Given status ∈ {created, confirmed, preparing, ready, awaiting_pickup_otp, out_for_delivery} and `onCancel` exists, when the tracking page loads, then a floating `Cancel Order` button is visible over the map area without expanding the sheet. |
| CAN-2 | Given status ∈ {delivered, cancelled}, then the floating button is not rendered. |
| CAN-3 | Given the floating button is tapped/clicked, then the tracker sheet expands, the existing cancel confirm panel opens, and the refund preview is refreshed. |
| CAN-4 | Given the confirm panel is open, then the floating button is hidden to avoid two competing cancel controls. |
| CAN-5 | Given a free-window order, then the confirm copy still shows the remaining seconds and the existing full-refund wording. |
| CAN-6 | Given an online-paid order, then the confirm panel shows the refund preview; given COD, then no refund amount is shown. |
| CAN-7 | Given the customer confirms, then the order becomes `cancelled`, the button disappears, and the existing cancelled state renders. |
| CAN-8 | Given the customer chooses `Keep Order`, then the confirm panel closes and the sheet remains usable. |
| CAN-9 | Given keyboard/screen-reader use, then the button has the accessible name `Cancel Order`, is focusable, and has at least a 44×44px hit area. |
| CAN-10 | Given the existing inline cancel control at the bottom of the sheet, then it still works exactly as before. |

### 2.3 Failure criteria

- The button overlaps the header, status pill, recenter control, or sheet handle.
- The button appears for a cancelled or delivered order.
- Clicking it cancels without a confirmation step.
- Clicking it leaves the sheet collapsed and the confirm panel unreachable.
- The map is absent (no coordinates) and the button still renders in a broken position; it
  must either render correctly in the map-free layout or be hidden.

---

## 3. Ratings consolidation

### 3.1 Aim

One admin destination for menu and ratings. No separate Ratings nav page.

### 3.2 Behaviour criteria

| ID | Given / When / Then |
|---|---|
| RAT-1 | Given the admin sidebar, then no `Ratings` item is present; `Menu Editor` remains. |
| RAT-2 | Given the owner opens `/admin/menu`, then the ratings section is visible in the same page, showing the display threshold input and the per-dish breakdown (name, average, count, up to 3 recent comments). |
| RAT-3 | Given the owner changes the threshold and saves, then the value persists and customer menu badges hide/show on the next load according to the same rule as before. |
| RAT-4 | Given the owner opens `/admin/ratings` directly, then they are redirected to `/admin/menu#ratings` (old bookmarks do not 404). |
| RAT-5 | Given a rating is submitted on a delivered order, then the menu editor ratings section reflects it after revalidation of `/admin/menu`. |
| RAT-6 | Given a deleted dish rating (`menu_item_id = NULL`), then the fallback label `Deleted dish` still renders. |
| RAT-7 | Given the customer menu, then rating badges and the `DishRatingPrompt` are unchanged. |

### 3.3 Failure criteria

- A dead `Ratings` nav link remains.
- The ratings section requires a second route or a full page reload to update.
- The threshold save path bypasses existing validation (`1..50`).
- Customer-facing rating behavior changes.

---

## 4. Order history by phone — deferred / out of scope

Status: **not in the current build**. The owner was only exploring the idea.

- Active order tracking stays link/session-based (`/track/order/[id]` with the signed
  `customer_session` order capability). The active-order flow must **not** ask for a phone
  number.
- No phone-number lookup endpoint, masked or otherwise, is added in this batch.
- Any future history feature requires a separate approved design with proof of ownership
  (WhatsApp OTP or equivalent) before any order data is exposed by phone number.

---

## 5. Manual verification script

Run after automated gates pass.

### 5.1 GST / checkout

1. Set restaurant GST to 5%, tax enabled. Add a ₹320 dish, delivery ₹45.
2. Cart/checkout: assert Subtotal 320.00, GST 16.00, Delivery 45.00, Total 381.00.
3. Place COD order; assert confirmation says ₹381.00.
4. SQL: `select total_amount, tax_amount, tax_rate from orders where id = '<id>'` →
   `381.00, 16.00, 5.00`.
5. Tracking page: GST row ₹16.00, Total ₹381.00.
6. Print: Taxable Value ₹479-like base, CGST/SGST split, grand total equals the screen.
7. Disable GST, repeat: no GST line, total 365.00, `tax_amount = 0`.
8. Place a test Razorpay order; assert Razorpay amount = 38100 paise.

### 5.2 Cancellation

1. New online order, ₹200 food, ₹40 delivery, 5% GST.
2. Cancel preview at stage 2 → ₹210.00; stage 3 → ₹200.00.
3. Legacy order with `tax_amount = 0` → stage 2 ₹200.00; stage 3 ₹190.48.
4. Change the profile rate, reopen the legacy/new order preview → unchanged stored values.

### 5.3 Cancel button

1. Open an active order on a phone viewport.
2. Floating `Cancel Order` is visible without dragging the sheet.
3. Click → sheet expands → confirm panel + refund preview.
4. Keep Order → panel closes; Cancel → cancelled state, button gone.

### 5.4 Ratings

1. Admin nav has no Ratings item.
2. `/admin/menu` shows the ratings section; threshold save works.
3. `/admin/ratings` redirects to `/admin/menu#ratings`.

### 5.5 Order history (deferred)

1. Confirm the active-order flow never prompts for a phone number.
2. Confirm no phone-based order lookup endpoint exists in this build.

### 5.6 Full history (only after a separate approved design)

1. Unverified phone request returns no orders.
2. Wrong code locks after 3 attempts.
3. Correct code restores full history on a fresh browser profile.

---

## 6. Traceability

| Area | Primary automated coverage |
|---|---|
| Bill math | `src/tests/unit/lib/billMath.test.ts` |
| Checkout UI | `src/tests/unit/components/BillDetails.test.tsx`, `CheckoutForm.tax.test.tsx`, `billingVc.test.tsx` |
| Server totals | `src/tests/unit/actions/orderActions.test.ts`, `orderActions.quote.test.ts`, `src/tests/integration/order-total-guard.test.ts` |
| Migration | new migration-level test + `src/tests/unit/migrations/runnerCoverage.test.ts` |
| Tracking/printing | `src/tests/unit/printer/electronPrint.test.ts`, tracking/print action tests |
| Refunds | `src/tests/unit/cancellation.test.ts`, `orderLifecycle.test.ts`, `adminActions.cancelStage.test.ts`, `trackActions.cancelPreview.test.ts` |
| Cancel button | `src/tests/unit/OrderTracker.test.tsx`, `src/tests/unit/app/track-order-page-layout.test.tsx` |
| Ratings | `DishRatingsPanel.test.tsx`, `dishRatingReads.test.ts`, new menu-editor coverage |
| Order history | deferred; no implementation or test changes in this batch |

## 7. Approval

Implementation starts only after these criteria are accepted. Any change to a numeric
expectation, a security rule, or the execution order is a plan change and must be
recorded here first.
