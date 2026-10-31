# GST-Exclusive Billing Visibility — Implementation Handoff

Date: 2026-10-27
Status: planned, no code changed
Scope: customer-facing bill transparency only

## 1. Goal

Menu prices are **base prices**. GST is added as a separate line at cart/checkout.
The delivery fee stays separate. No platform fee, packaging fee, commission markup,
or other invented charges.

Target example at 5% GST:

| Line | Amount |
|---|---:|
| Menu item | ₹320.00 |
| GST (5%) | ₹16.00 |
| Delivery fee | ₹45.00 |
| **Total payable** | **₹381.00** |

This is intentionally different from the current model. The same ₹320 dish will
cost ₹336 before delivery, not ₹320 all-in. That price increase must be accepted
before implementation.

## 2. Current behaviour

The app is currently **GST-inclusive**:

- Menu price: ₹320, already containing GST.
- Delivery fee: ₹45.
- Total: ₹365.
- GST is extracted from the ₹320 for display only.

Relevant code:

- `src/lib/billMath.ts:62` — `taxTotal = taxable * rate / (100 + rate)`.
- `src/lib/billMath.ts:65` — `base = taxable - taxTotal`.
- `src/components/BillDetails.tsx:37` — GST shown as an extracted amount.
- `src/components/BillDetails.tsx:40` — microcopy says `Prices include GST`.
- `src/lib/offers.ts:71` — final total is `subtotal - discount + delivery`, with no tax.
- `src/app/actions/orderActions.ts:285-290` — server total is the offer total, with no tax.
- `supabase/migrations/20260930000000_orders_restaurant_id.sql:57-60` — RPC recomputes
  `line_sum + delivery - discount` and ignores any client total.

## 3. Target behaviour

- Menu cards show the base price exactly as entered by the restaurant.
- Cart summary shows:
  - item subtotal,
  - discount if any,
  - estimated GST,
  - delivery fee if any,
  - total payable including GST.
- Checkout bill shows the same lines and the final payable amount.
- `createOrder`, `quoteOrder`, Razorpay, COD confirmation, and the stored
  `orders.total_amount` all use the same tax-inclusive total.
- GST is calculated on the discounted food subtotal:
  `taxable = itemsSubtotal - discountAmount`.
- Delivery fee is not taxed in this change.
- Tax is stored on the order so later profile changes cannot alter historical
  bills or refund calculations.

## 4. Non-goals

- No Zomato-style platform fee.
- No packaging fee.
- No commission markup inside menu prices.
- No 18% GST on delivery.
- No per-category tax slabs in this change. One restaurant-level GST rate only.
- No change to historical order totals.
- No backfill of old orders with tax amounts.

## 5. Implementation plan

### 5.1 Bill math

File: `src/lib/billMath.ts`

Change from inclusive to exclusive:

```text
taxable   = round2(itemsSubtotal - discountAmount)
taxTotal  = taxEnabled ? round2(taxable * rate / 100) : 0
cgst      = round2(taxTotal / 2)
sgst      = round2(taxTotal - cgst)
base      = taxable
total     = round2(base + taxTotal + deliveryFee)
roundOff  = totalAmount == null ? 0 : round2(totalAmount - total)
```

Add `total` to `BillMath`. Make `totalAmount` optional. Keep the existing
`round2`, `toPaise`, and `fromPaise` helpers.

The same formula must be mirrored in `electron/printer/billMath.js`.

### 5.2 Client pricing

Files: `src/components/CheckoutForm.tsx`, `src/components/CheckoutSummary.tsx`,
`src/app/checkout/page.tsx`

`applyOffers()` should remain responsible only for discount and delivery. Tax is
computed from the offer result with `computeBillMath`.

Create one payable total in `CheckoutForm`:

```text
offerResult = applyOffers(totalPrice, deliveryFee, activeOffers)
bill        = computeBillMath({
                itemsSubtotal: totalPrice,
                discountAmount: offerResult.discountAmount,
                deliveryFee: offerResult.finalDeliveryFee,
                taxEnabled: taxCfg.taxEnabled,
                gstRate: taxCfg.gstRate,
              })
payableTotal = bill.total
```

Replace every use of `offerResult.finalTotal` that represents money owed with
`payableTotal`, including:

- price-confirm comparisons,
- `buildOrderPayload().total_amount`,
- idempotency fingerprint `total`,
- Razorpay amount,
- COD confirmation,
- the pay button label,
- `BillDetails totalAmount`.

`CheckoutSummary` currently only receives `OfferResult`. It also needs the tax
config or a precomputed `payableTotal` so the summary shown above the form matches
the form's bill. The simplest option is to pass tax config through the checkout
page and compute the same bill there.

### 5.3 Server pricing

File: `src/app/actions/orderActions.ts`

Extend `computeOrderPricing(input, restaurantId)` to read the tenant's tax config:

```text
restaurant_profile.tax_enabled
restaurant_profile.gst_rate
```

Rules:

- No `restaurantId` → tax disabled, matching current tests and legacy setups.
- Profile row missing → tax disabled.
- Profile read error → fail the quote/order with a clear error; do not silently
  undercharge.
- Compute tax after offers, on `serverTotal - discountAmount`.
- Return `taxAmount`, `taxRate`, and `taxEnabled` from pricing.
- Set `pricing.serverTotal` to the tax-inclusive total.

`createOrder` already resolves the deployment tenant. Pass that `restaurantId`
into `computeOrderPricing`. `quoteOrder` must also resolve the tenant and pass it,
otherwise the displayed quote and the created order can disagree.

Add to `orderData`:

```text
tax_amount: pricing.taxAmount
tax_rate:   pricing.taxRate
```

`generateRazorpayOrder`, webhook verification, and reconciliation already compare
against `orders.total_amount`; they need no formula change if the stored total is
correct.

### 5.4 Database migration and RPC

Add a restaurant-neutral migration, for example:

`supabase/migrations/20261027000000_orders_tax_amount.sql`

Contents:

```sql
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS tax_amount NUMERIC(10,2) NOT NULL DEFAULT 0;
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS tax_rate NUMERIC(5,2) NOT NULL DEFAULT 0;
```

Then replace `create_order_with_items` so it reads and stores tax:

```sql
v_tax := COALESCE((p_order->>'tax_amount')::numeric, 0);
v_expected := v_line_sum + v_delivery_fee - v_discount + v_tax;
```

Insert `tax_amount` and `tax_rate` in the `INSERT` column list and `SELECT` values.
Keep the existing HUNT-004 guard, idempotency handling, tenant stamping,
`search_path` pin, and revoke/grant posture.

Update:

- `src/types/database.types.ts` — `orders` Row/Insert/Update.
- `scripts/apply_migrations.mjs` — add the new migration to the allowlist.
  `src/tests/unit/migrations/runnerCoverage.test.ts` requires this.

Old orders keep `tax_amount = 0`, so their existing inclusive totals remain valid.

### 5.5 Bill display

File: `src/components/BillDetails.tsx`

- Show GST as an **added** line, e.g. `GST (5%)`.
- Remove `Prices include GST`.
- Replace it with `GST is added at checkout` or `Menu prices exclude GST`.
- Grand total must be the computed `m.total`, not an independently passed
  pre-tax total.
- Keep the optional `totalAmount` input only for reconciliation/round-off.
- Keep the single merged GST line on screen; the statutory CGST/SGST split stays
  on the printed bill.

### 5.6 Customer tracking page

File: `src/app/track/order/[id]/page.tsx`

Add a GST row using the order's stored `tax_amount` when greater than zero:

```text
Subtotal
GST
Delivery Fee
Discount
Total Payable
```

Use `order.total_amount` for the total. Do not recompute historical tax from the
current restaurant profile.

`src/app/actions/trackActions.ts` must select `tax_amount` in the tracking query
and both order-lookup queries. `OrderRecord` already extends the generated
`orders` row type, so it will expose the field after `database.types.ts` is updated.

### 5.7 Printer

Files: `src/types/print.ts`, `src/app/actions/printActions.ts`,
`electron/printer/billMath.js`, `electron/printer/bill.js`

- Add `taxAmount` to `PrintDTO`.
- Select `tax_amount` from `orders` in `getOrderForPrint`.
- Pass the stored `taxAmount` to the bill builder.
- Print `Taxable Value` as the pre-tax base.
- Print CGST/SGST from the added tax split.
- For historical orders with `tax_amount = 0`, print no tax lines and keep the
  stored grand total unchanged.
- Do not recompute historical tax from the current profile; the rate may have
  changed since the order was placed.

### 5.8 Cancellation and refunds

File: `src/lib/cancellation.ts`

The refund matrix must preserve its meaning under exclusive tax:

| Stage | Meaning | Refund |
|---|---|---|
| 0 | free window | full `total_amount` |
| 1 | after window, no rider | `total_amount - cancellationFee` |
| 2 | rider assigned, not picked up | food including GST = `taxable + taxTotal` |
| 3 | picked up | food excluding GST = `taxable` |

Callers that currently fetch `restaurant_profile` must instead prefer the order's
stored tax:

- `src/app/actions/orderActions.ts` — customer cancellation.
- `src/app/actions/trackActions.ts` — cancel preview.
- `src/app/actions/adminActions.ts` — admin cancellation.

Select `tax_amount` and `tax_rate` with the order.

Legacy-order guard:

- New orders: `tax_amount > 0` when tax is enabled → exclusive semantics.
- Old orders: `tax_amount = 0` but the order was inclusive → use the old
  inclusive calculation so stage 2/3 refunds are not inflated.
- Tax disabled: zero tax in either mode.

Do not let an old inclusive order be treated as if its subtotal were pre-tax.

### 5.9 Admin settings wording

File: `src/components/admin/RestaurantInfoForm.tsx`

Current label: `Show GST on bills`.
Current help: `GST rate % (used for the printed tax split)`.

Change to wording that makes the charged amount explicit:

- Label: `Add GST at checkout`
- Help: `GST is added on top of menu prices and is charged to the customer.`
- Keep the GST rate field.
- Make clear that changing this setting changes the amount the customer pays.

## 6. File map

| Area | Files |
|---|---|
| Bill math | `src/lib/billMath.ts`, `electron/printer/billMath.js` |
| Checkout UI | `src/components/BillDetails.tsx`, `src/components/CheckoutForm.tsx`, `src/components/CheckoutSummary.tsx`, `src/app/checkout/page.tsx` |
| Server pricing/order | `src/app/actions/orderActions.ts` |
| Tracking | `src/app/actions/trackActions.ts`, `src/app/track/order/[id]/page.tsx` |
| Printing | `src/types/print.ts`, `src/app/actions/printActions.ts`, `electron/printer/bill.js` |
| Cancellation | `src/lib/cancellation.ts`, `src/app/actions/trackActions.ts`, `src/app/actions/adminActions.ts`, `src/app/actions/orderActions.ts` |
| Schema | new migration in `supabase/migrations/`, `src/types/database.types.ts`, `scripts/apply_migrations.mjs` |
| Settings | `src/components/admin/RestaurantInfoForm.tsx` |

## 7. Tests to update or add

Existing inclusive expectations that will change:

- `src/tests/unit/lib/billMath.test.ts`
  - 479 @ 5%: tax 23.95, base 479, total 522.95 with ₹20 delivery.
  - 350 after discount: tax 17.50.
  - 112 @ 12%: tax 13.44.
  - Keep TS/CJS parity test.
- `src/tests/unit/printer/electronPrint.test.ts`
  - Update inclusive split expectations.
  - Add an explicit exclusive-tax bill test.
- `src/tests/unit/components/BillDetails.test.tsx`
  - New GST amount, new microcopy, new grand total.
- `src/tests/unit/billingVc.test.tsx`
  - VC-G1/G3/G4 totals and tax values.
  - VC-G2 taxes-off total stays unchanged.
- `src/tests/unit/components/CheckoutForm.tax.test.tsx`
  - New tax and total; new microcopy.
- `src/tests/unit/cancellation.test.ts`
  - Exclusive stage 2/3 expectations.
  - Add a legacy inclusive-order case to prevent over-refund.
- `src/tests/unit/actions/orderLifecycle.test.ts`
  - Stage-3 refund expectation changes from `190.48` to `200` for a new
    exclusive order with ₹200 food at 5%.
- `src/tests/unit/actions/orderActions.quote.test.ts`
  - Tenant is null in the existing mock, so no profile lookup should occur and
    current totals should stay valid.
- `src/tests/unit/actions/orderActions.test.ts`
  - Add a default `restaurant_profile` mock (`maybeSingle` → null) so tenant-A
    tests continue to run with tax disabled.
  - Add a dedicated tax-enabled create-order test that asserts `tax_amount`,
    `tax_rate`, and the final RPC total.
- `src/tests/integration/order-total-guard.test.ts`
  - Keep the existing zero-tax case.
  - Add a tax-inclusive case once the RPC migration is applied.
- `src/tests/unit/migrations/runnerCoverage.test.ts`
  - Automatically covers the new migration if it is in the runner allowlist.
- Add a migration-level test asserting:
  - `tax_amount` and `tax_rate` columns exist.
  - RPC includes `+ v_tax` in `v_expected`.
  - RPC inserts both tax columns.
  - RPC still revokes PUBLIC and grants service_role.

Do not add restaurant-specific values to tests or migrations.

## 8. Acceptance criteria

1. A ₹320 dish at 5% GST displays ₹320 on the menu/cart subtotal.
2. Cart/checkout displays GST ₹16 and delivery ₹45 as separate lines.
3. The pay button, Razorpay order, COD confirmation, and stored
   `orders.total_amount` all equal ₹381.
4. `BillDetails` says GST is added at checkout, not included.
5. The customer tracking page shows the same GST line for new orders.
6. Printed bills show taxable value, CGST, SGST, and the same grand total as the
   screen.
7. Old orders keep their original totals and refunds.
8. A tax-disabled restaurant still totals `subtotal - discount + delivery`.
9. Changing the GST rate in admin settings changes new orders only.
10. No platform fee, packaging fee, commission markup, or delivery GST is added.

## 9. Risks and open decisions

- **Price increase:** the same menu price now costs more at checkout. Confirm the
  owner accepts this before implementation.
- **Rounding:** recommendation is to keep exact paise and display two decimals.
  Do not round the payable total to the nearest rupee unless a separate decision
  is made.
- **Client/server drift:** the client tax config and server profile can diverge
  briefly. The existing price-confirm popup will catch the difference, but the
  server remains authoritative.
- **Legacy orders:** must be detected by stored `tax_amount`/`tax_rate`, not by
  the current profile. This is the main refund-risk area.
- **Per-category GST:** not handled. If the restaurant later needs 5% food and
  18% other categories, that requires item-level tax metadata and a larger change.
- **Delivery GST:** not included. If the restaurant is aggregator-style or the CA
  requires GST on delivery, add it as a separate explicit decision.

## 10. Verification

Suggested tier after implementation:

1. `npm run lint`
2. Targeted Vitest:
   `npx vitest run src/tests/unit/lib/billMath.test.ts src/tests/unit/components/BillDetails.test.tsx src/tests/unit/components/CheckoutForm.tax.test.tsx src/tests/unit/billingVc.test.tsx src/tests/unit/cancellation.test.ts src/tests/unit/actions/orderActions.test.ts src/tests/unit/actions/orderActions.quote.test.ts src/tests/unit/printer/electronPrint.test.ts`
3. `npm run build`
4. Apply the migration only after code and tests pass.
5. Manual check with a COD order and a test Razorpay order:
   - menu/cart subtotal,
   - GST line,
   - delivery line,
   - total,
   - stored `orders.tax_amount`, `tax_rate`, `total_amount`,
   - printed bill,
   - tracking page.
