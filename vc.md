# Verification Criteria (VC)

> Behavior bar for the working session. These are **business-outcome** checks, not
> "lint passed". Each one drives the real code path (`buildBill`, `getOrderForPrint`)
> and asserts the emitted output / returned DTO.
>
> Red-before / green-after is the acceptance signal: a VC that cannot fail on the
> current/buggy code is not proof.

---

## A. Razorpay payment line — "never overstate that money was paid"

**Governing rule (invariant):** the printed payment line may **never overstate** what
happened. `Paid Online` is allowed **only** when `payment_status === 'paid'`. Anything
uncertain or unpaid must read as *not paid*.

### VC-1 — COD always reads "Pay on Delivery"
- **Rule:** COD is collected on delivery.
- **Drive:** `buildBill(stub, dto)` with `paymentMethod:'cod'`, any status.
- **PASS:** emitted line `Pay on Delivery`; never `Paid Online`, never `Payment Pending`.
- **FAIL:** any `Paid Online` on a COD order.

### VC-2 — Captured online payment reads "Paid Online"
- **Rule:** money confirmed by Razorpay → receipt may say paid.
- **Drive:** `buildBill(stub, { paymentMethod:'online', paymentStatus:'paid' })`.
- **PASS:** line is exactly `Paid Online`.
- **FAIL:** `Payment Pending` for a genuinely paid order (over-conservative is also wrong).

### VC-3 — Unconfirmed online payment must NOT read "Paid Online" (core bug)
- **Rule:** online orders start `payment_status:'pending'`; Razorpay hasn't confirmed.
- **Drive:** `buildBill(stub, { paymentMethod:'online', paymentStatus:'pending' })`.
- **PASS:** line is `Payment Pending`; the string `Paid Online` is absent.
- **FAIL:** bill says `Paid Online` → **this is today's behavior; must be RED before the fix.**

### VC-4 — Failed online payment reads "Payment Pending"
- **Drive:** `paymentStatus:'failed'`.
- **PASS:** `Payment Pending`, not `Paid Online`.

### VC-5 — Refunded / requires-refund must NOT read "Paid Online"
- **Drive:** `paymentStatus:'requires_refund'` and `'refunded'`.
- **PASS:** neither prints `Paid Online` (prints `Payment Pending`).
- **Why:** a voided payment is not a settled sale; "Paid" is a false record.

### VC-6 — Missing / null status fails *safe* (toward "not paid")
- **Drive:** DTO with `paymentStatus` undefined / `null` / `''` (legacy rows, bad data),
  `paymentMethod:'online'`.
- **PASS:** `Payment Pending`. Never `Paid Online`.
- **Why:** unknown must default to the non-overstating label.

### VC-7 — The status actually reaches the DTO from the DB (integration)
- **Drive:** real `getOrderForPrint` with the `orders` row mock carrying `payment_status:'pending'`.
- **PASS:** `res.data.paymentStatus === 'pending'`.
- **FAIL:** DTO omits / ignores `payment_status` (select + DTO field must both be wired).
  *This is the half a printer-only test cannot catch.*

### VC-8 — Full chain: DB row → DTO → printed line
- **Drive:** `getOrderForPrint` (mocked DB) → feed `res.data` straight into `buildBill(stub)`.
- **PASS A:** row `payment_status:'pending'` (online) ⇒ printed line `Payment Pending`.
- **PASS B:** row `payment_status:'paid'` (online) ⇒ printed line `Paid Online`.
- **Why:** proves the wire is connected end-to-end, not two units agreeing by luck.

### VC-9 — No overstating artifacts (regression guards)
- **PASS:** no emitted line equals `println:PAID`; no line contains `Cash on Delivery`.

### VC-10 — Money is untouched (must not regress)
- **Drive:** same order through `buildBill`.
- **PASS:** `GRAND TOTAL` line equals `orders.total_amount` (`Rs. 499.00` for the fixture).

### VC-11 — Cancelled orders still refuse to print
- **Drive:** `getOrderForPrint` with `order_status:'cancelled'`.
- **PASS:** returns `{ success:false, error:/cancelled/ }` (unchanged).

**Touched by this fix:** `src/types/print.ts`, `src/app/actions/printActions.ts`,
`electron/printer/bill.js` (+ tests `electronPrint.test.ts`, `printActions.test.ts`,
`CheckoutForm.tax.test.tsx`).

---

## B. Checkout GST display — "screen never disagrees with the paper bill"

**Governing rule (invariant):** the checkout must mirror the paper bill. When taxes are
enabled the billed GST must appear (merged into one line is fine); when disabled, all tax
lines disappear — and the customer's payable amount never changes either way.

### VC-G1 — Taxes ON → merged single GST line
- **Drive:** render `BillDetails` (and `CheckoutForm`) with `taxEnabled:true`, `gstRate:5`.
- **PASS:** one line `GST (Govt. Taxes)` with the correct merged value (`₹22.81` for the
  479 subtotal vector). CGST / SGST split lines are absent from the **screen**.
- **FAIL:** two split lines on screen, or a wrong GST amount.

### VC-G2 — Taxes OFF → no tax lines, totals unchanged
- **Drive:** `taxEnabled:false`.
- **PASS:** no `GST (Govt. Taxes)`, no `Taxable Value`, no `Prices include GST`;
  `Sub Total` and `GRAND TOTAL` still present; grand total identical to the taxes-on case.
- **Why:** enabling/disabling tax display must never change what the customer owes.

### VC-G3 — Screen total == paper bill grand total (parity)
- **Drive:** render the screen and drive real `buildBill` with the same vector.
- **PASS:** the on-screen total equals the printer `GRAND TOTAL` line (`₹499.00` / `Rs. 499.00`).

### VC-G4 — Paper bill keeps the statutory split
- **Drive:** real `buildBill`, `taxEnabled:true`.
- **PASS:** printer still emits `Taxable Value` + `CGST 2.5%` + `SGST 2.5%`
  (screen simplification must not strip the receipt).

---

## Run (Tier 2)
```
npm run lint
npx vitest run src/tests/unit/printer/electronPrint.test.ts `
               src/tests/unit/actions/printActions.test.ts `
               src/tests/unit/components/BillDetails.test.tsx `
               src/tests/unit/components/CheckoutForm.tax.test.tsx `
               src/tests/unit/lib/billMath.test.ts
npm run build
```

**Acceptance:** VC-3, VC-6, VC-7 must fail on the current code and pass after the fix;
all other VCs must stay green (no regressions).
