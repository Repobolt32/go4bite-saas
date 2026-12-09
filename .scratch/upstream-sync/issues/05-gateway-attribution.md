# SYNC-05 — Gateway-fee attribution in refunds

**Status:** done (semantics implemented; Razorpay webhook route untouched)  
**Blocked by:** 01  
**Wave:** 1  
**Source:** `1cbe84e` (`fix(refunds): deduct the gateway fee at stages 1-3, exactly once`)

## Goal

Deduct Razorpay's actual fee exactly once, and only when the **customer** caused the cancellation. Owner, admin, auto, and UTF cancels refund in full; the owner bears the gateway fee.

## Upstream vs our rule

| Case | Upstream | ADR-0002/0004 (ours) |
|---|---|---|
| Stage 0 customer | no deduction | **deduct** gateway |
| Stage 1-2 customer | deduct | deduct |
| Stage 3 customer | deduct | deduct |
| Owner reject / UTF / admin / auto | deduct (no attribution) | **no deduction** |

## Work

- `src/lib/refundAmount.ts`
  - add `cancelledBy: string | null` to the stage input;
  - deduct `providerFeePaise` when `cancelledBy === 'customer'` and `paymentMethod !== 'cod'`, for stages 0–3;
  - never deduct for `owner`, `admin`, `auto`, or null;
  - keep the fee subtraction before `alreadyRefundedPaise` so it is charged exactly once.
- `src/lib/refundExecution.ts`, `src/lib/refundRecovery.ts`
  - select `cancelled_by` with the order;
  - pass it into the resolver.
- `src/lib/webhookHandlers.ts` and any refund path under `src/app/api/webhook/razorpay/**`
  - same selection/passing; approval required before editing these files.
- Unit tests for every combination: stage × cancelled_by × online/COD × already-refunded.

## Acceptance

- Customer stage 0: refund = total − provider fee.
- Customer stage 1+: refund = entitlement − provider fee, never double-charged.
- Owner/admin/auto: refund = full captured residual, regardless of stage.
- COD: no provider fee in any case.
- The recovery cron produces the same amount as the live path.
- A tenant-A refund uses A's payment row and A's credentials; B is untouched.

## Out of scope

- Changing the stage math for stage 2/3 (S2).
- `resolveRazorpayCredentials` changes; if needed, request approval.

## Comments
