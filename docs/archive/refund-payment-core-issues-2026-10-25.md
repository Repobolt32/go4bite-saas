# Refund / Payment Core Issues

Date: 2026-10-25
Scope: Razorpay refunds triggered by order cancellation. Unrelated findings excluded.

## Summary

| # | Issue | Severity |
|---|---|---|
| 1 | Customer stage-0 cancel does not initiate a Razorpay refund immediately | High |
| 2 | Customer cannot cancel at stages 1-3; partial refunds are admin-only | High |
| 3 | Partial refunds can become full refunds on retry, manual mark, or cron | Critical |
| 4 | Late payment capture can leave the stored refund amount at 0 | High |

## 1. Customer stage-0 cancel does not refund immediately

The customer can cancel within 30 seconds, but the server only flags the payment:

- `src/app/actions/orderActions.ts:1000-1002` sets `payment_status = 'requires_refund'`.
- No Razorpay call is made in `cancelOrder`.
- The recovery cron refunds it later: 30-minute grace plus a 10-minute cron interval (`src/app/actions/ownerActions.ts:1400`, `1510-1516`).
- The only refund entry point, `initiateRefund`, requires an admin session (`src/app/actions/ownerActions.ts:1264`), so customer cancellation cannot call it as-is.

Result: the customer waits roughly 30-40 minutes, while the lifecycle plan requires an immediate stage-0 refund (`docs/plans/2026-10-18-order-lifecycle-hardening-PLAN.md`, Part B).

## 2. Customer cannot cancel at stages 1-3

After the 30-second window, cancellation is refused server-side:

- `src/app/actions/orderActions.ts:976-981` returns "Cancellation window closed."
- The UI hides the cancel button and shows "call the restaurant" (`src/components/OrderTracker.tsx:594-596`, `676-689`).

The stage-aware refund math exists, but only the admin path applies it:

- `src/app/actions/adminActions.ts:152-187` computes the stage amount.
- `src/app/actions/adminActions.ts:235` calls `initiateRefund(orderId, refundAmount)`.

Result: stages 1-3 are not customer-facing. A customer who wants to cancel after 30 seconds must phone the restaurant, and the restaurant must cancel on their behalf.

## 3. Partial refunds can become full refunds

The stage amount is stored in `orders.cancellation_refund_amount`, but two retry paths ignore it:

1. **Manual "Mark Refunded"** calls `initiateRefund(orderId)` without an amount (`src/app/actions/orderActions.ts:1152`). `initiateRefund` then refunds the full captured residual (`src/app/actions/ownerActions.ts:1271-1275`, `1305-1315`).
2. **Recovery cron** selects only `total_amount` and refunds the full captured residual for stale `requires_refund` orders (`src/app/actions/ownerActions.ts:1512-1516`, `1551-1568`).

So a stage-2 or stage-3 cancellation that fails its first refund attempt, or is manually marked refunded, can refund the full order amount instead of the partial amount. This returns the non-refundable delivery fee and GST to the customer and is a direct money loss.

Stage 0 is unaffected because its refund is the full order amount.

## 4. Late payment capture can store a 0 refund amount

`cancelOrder` stores `cancellation_refund_amount` only when `payment_status` was already `paid` at read time (`src/app/actions/orderActions.ts:998`). If payment is captured between the read and the guarded update, the second write only flags `requires_refund` (`src/app/actions/orderActions.ts:1024-1033`) and leaves the amount at 0.

The recovery cron would then refund the full captured residual. For stage 0 that is correct, but once customer cancellation is enabled for stages 1-3, this becomes another over-refund path.

## Required outcome

- Stage-0 customer cancellation must trigger the exact refund immediately.
- Customer cancellation at stages 1-3 must compute and refund the correct partial amount server-side.
- Every retry path (manual mark, cron, webhook failure recovery) must use `cancellation_refund_amount` when present, clamped to the captured residual.
- Late-captured payments must retain the stage-computed refund amount.
