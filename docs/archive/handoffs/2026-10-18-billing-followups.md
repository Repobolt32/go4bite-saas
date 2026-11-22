# Handoff — Checkout tax display + printed-bill payment line (2 open items)

**Date:** 2026-10-18
**Scope:** Exactly two follow-ups. Nothing else. Do not treat this as a full session summary.
**Repo:** `E:\desktop\go4bite\go4bite-code` (branch `master`). Both items are independent and can be done on one short-lived branch off `master`.

**Plan:** `docs/plans/2026-10-18-billing-followups-PLAN.md` (decisions locked, tasks, and behavioral Verification Criteria VC-1…VC-7 for a goal session). Decisions (A) = bill-parity "Bill Details"; (B) = env flag `NEXT_PUBLIC_ENABLE_COD` default off.

The two open items:

1. **Customer checkout shows no tax info** — the printed bill shows `Taxable Value` + `CGST/SGST` (when `tax_enabled`), but the on-screen checkout shows none. Decide and implement one.
2. **Printed bill hard-codes `Paid Online`** — even for `payment_method: 'cod'` orders. Fix the bill line, and decide how COD itself is gated.

Sign-off questions are in the **Pending decisions** section — answer those before coding item 1.

---

## Item 1 — Show tax information on the customer checkout

### Current behavior (verified)
- `src/app/checkout/page.tsx` is a **client** component (`"use client"`). It only loads `getPublicLicenseState()` (line 18). It does **not** fetch `restaurant_profile`.
- Price lines rendered by `src/components/CheckoutSummary.tsx` (Discount / Free Delivery / **Total Payable** = `offerResult.finalTotal` or `totalPrice`) and the `CheckoutForm` footer (`src/components/CheckoutForm.tsx:1140-1176`: items subtotal, discount, delivery, **Total `₹{offerResult.finalTotal}`**).
- **No `GST` / `CGST` / `SGST` / `Taxable` string exists anywhere on the checkout flow.** Tax is print-only today.

### What the printed bill shows (reference for parity)
`electron/printer/bill.js:50-58` prints, when `r.taxEnabled`:
- `Sub Total` = `itemsSubtotal`
- `[Discount]` (if > 0)
- `Taxable Value` = `itemsSubtotal - discount`
- `CGST {rate/2}%` and `SGST {rate/2}%`, only when `taxTotal > 0`

GST is **inclusive** — the tax rows are a carve-out carved *out of* the line total, not added. The retail total is unchanged: `total = itemsSubtotal − discount + delivery (+ round-off)` and `GRAND TOTAL = orders.total_amount`.

### Data needed (not currently on the checkout page)
- `restaurant_profile.tax_enabled` (boolean, default false)
- `restaurant_profile.gst_rate` (number, default 5)

Both are already exposed via other server actions; there is **no** public read wired into checkout yet. Existing precedents for a public, safe read: `src/app/actions/paymentSettingsActions.ts` → `getPublicPaymentConfig()` (rate-limited, public) and `src/app/actions/settingsActions.ts` → `getAppSettings()` (marked "public-by-design read (anonymous checkout needs …)"). Add or extend one of these rather than inventing a new pattern; keep it returning `{ success, data?, error? }`.

### Math to display (must match the bill)
Inclusive GST, identical to `computeBillMath` in `electron/printer/billMath.js`:
```
taxable   = itemsSubtotal - discount
rate      = gstRate > 0 ? gstRate : 5
taxTotal  = round2(taxable * rate / (100 + rate))
cgst      = round2(taxTotal / 2)
sgst      = round2(taxTotal - cgst)
base      = round2(taxable - taxTotal)
```
Do **not** import `billMath.js` into the Next bundle — it is CommonJS and lives under `electron/`. Re-implement the small calc in TS (or share via a tiny TS module). TypeScript strict, **no `any`**.

### Pending decision (A) — pick one
- **(A1) Single inclusive line** *(recommended)*: e.g. `Incl. GST @ 5% · ₹22.81`, or `Prices include taxes`. Renders only when `tax_enabled`. Consumer-friendly; the same total; no "why don't the numbers add up" confusion.
- **(A2) Full CGST/SGST table**: mirror the bill exactly (`Taxable Value`, `CGST x%`, `SGST x%`). B2B-grade parity but usually reads as an extra charge to retail buyers.

### Constraints for item 1
- **Display-only.** Do not change any total, pricing, offer, or order logic. `CheckoutForm` already reconciles the displayed total vs the server total with a "Price updated" confirm modal (`CheckoutForm.tsx:150, 809-905, 1274`) — leave that intact.
- Do **not** modify `src/app/actions/orderActions.ts`, `src/lib/offers.ts`, `src/lib/pricing.ts`.
- No restaurant-specific values; everything flows through `restaurant_profile`.

---

## Item 2 — Printed bill payment line + COD gating

### Current behavior (verified)
- `electron/printer/bill.js:69` unconditionally prints `printer.println('Paid Online');`.
- The DTO already carries the real method: `src/types/print.ts:32` `paymentMethod: string;`, mapped in `src/app/actions/printActions.ts:84` as `paymentMethod: order.payment_method ?? 'online'`.
- So a `cod` order prints a bill that **wrongly says "Paid Online"**.
- A test currently **enforces** the wrong behavior: `src/tests/unit/printer/electronPrint.test.ts`
  - line 119: asserts `println:Paid Online`
  - lines 124-130: `'never prints a PAID stamp or a Cash on Delivery line, even for cod payment_method'` — asserts no `Cash on Delivery`, no `PAID`, and still `Paid Online`.

### Fix (2)
Make the payment line data-driven in `bill.js` (replace line 69):
- `dto.paymentMethod === 'cod'` → print `Pay on Delivery` (or `Cash on Delivery`)
- otherwise → `Paid Online`

Update `electronPrint.test.ts:124-130` to assert the COD branch instead of forbidding it (e.g. `cod` emits `println:Pay on Delivery`; `online` emits `println:Paid Online`). Keep the "no standalone `PAID` stamp" assertion (the plan dropped the PAID stamp deliberately).

> Note: this **reverses** an earlier decision that the bill always prints `Paid Online`. That decision is superseded by the requirement that the bill must not mislabel a COD order.

### Pending decision (B) — how COD itself is gated
Current state: in `src/components/CheckoutForm.tsx`, the **online** button renders only when `paymentCfg.enabled` (from `getPublicPaymentConfig()`), but the **COD** button (`CheckoutForm.tsx:1218-1235`, `onClick={handleCOD}` at 1224, label at 1233) renders **unconditionally** — no flag exists anywhere. A clone with Razorpay unconfigured therefore becomes COD-only.

Recommendation: **gate COD with a build-time env flag**, `NEXT_PUBLIC_ENABLE_COD` (default **off**), and hide the COD button when it is not `'true'`. Follow the existing env-flag pattern (`NEXT_PUBLIC_NATIVE_PUSH_ENABLED === 'true'` in `src/hooks/usePushRegistration.ts:45`; `NEXT_PUBLIC_GRACE_PERIOD_MS` in `src/app/admin/layout.tsx:98`).
- Rationale: COD is testing-only and will be stopped/not shipped, so a permanent admin DB toggle (schema column + settings UI + validation + tests) is over-engineering. An env flag gives prod = no COD, test builds = COD on, and is a one-line delete later.
- **Do not** add an admin toggle now. If COD later becomes a real feature, promote it to the same public-config surface as `onlinePayEnabled` (optionally backed by an `app_settings.cod_enabled` column, mirroring `delivery_enabled`).
- Leave `orderActions.ts` accepting `payment_method: 'cod'` (do not touch that file); the flag only governs what the checkout UI offers.

---

## Constraints (both items)
- Display-only. TS strict, **no `any`**. Server Actions return `{ success, data?, error? }`.
- Do **not** touch: `src/app/actions/orderActions.ts`, `src/lib/offers.ts`, `src/lib/pricing.ts`, `src/lib/razorpay.ts`, or any auth code.
- KOT layout is unrelated and must stay unchanged (`electron/printer/kot.js`).
- No restaurant-specific values in code/tests; brand/config flows through `restaurant_profile`.
- If item 2 changes anything under `electron/printer/`, re-run the printer unit tests.

## Verification
- **Tier 1** per touched area: `npm run lint` + `npx vitest run <touched test files>`.
- **Tier 2** (behavior/logic): Tier 1 + `npm run build`.
- **Tier 3** at session end: `npm run lint && npm run test && npm run build`.
- Behavioral proof for item 2: drive the real `buildBill` with a printer stub for both `paymentMethod: 'online'` and `'cod'` and show the emitted lines (`println:Paid Online` vs `println:Pay on Delivery`).
- Behavioral proof for item 1: render the real checkout with `tax_enabled` on/off and assert the tax line's presence/absence and its value equals the inclusive carve-out.

## Suggested order
1. **Item 2 bill line** (small, ~2 lines + one test) — removes the mislabeled-bill bug.
2. **COD flag** (decision B) — hide the button when `NEXT_PUBLIC_ENABLE_COD !== 'true'`.
3. **Item 1** (decision A) — implement the chosen tax display.

## Pending decisions (answer before coding)
- **(A)** Checkout tax display: **single inclusive line** *(recommended)* or **full CGST/SGST table**?
- **(B)** COD gating: **env flag `NEXT_PUBLIC_ENABLE_COD`, default off** *(recommended)* or **admin DB toggle**?
