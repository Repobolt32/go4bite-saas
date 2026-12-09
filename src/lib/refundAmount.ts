import { toPaise } from '@/lib/billMath';

export interface RefundAmountInput {
  /**
   * Stage-computed refund stored on the order, in rupees.
   * - `null` / `undefined` — not recorded (legacy row or non-cancellation refund):
   *   refund the full captured residual.
   * - `0` — explicit zero entitlement (e.g. discount ate entire subtotal):
   *   nothing should be refunded.
   * - positive number — the stage-computed entitlement in rupees.
   */
  storedRefundRupees: number | null | undefined;
  /** Original captured amount from the provider, in paise. */
  paymentAmountPaise: number;
  /** Amount the provider already refunded, in paise. */
  alreadyRefundedPaise?: number | null;
}

/**
 * Resolve how much to refund, in paise.
 *
 * - `storedRefundRupees` is `null`/`undefined` (legacy rows, non-cancellation
 *   refunds): refund the full captured residual.
 * - `storedRefundRupees` is exactly `0` (explicit zero entitlement — e.g. a
 *   deep discount erased the entire food subtotal): nothing to refund.
 * - `storedRefundRupees` is positive: refund the smaller of the recorded
 *   entitlement (minus anything already refunded) and the captured residual.
 * Every path is clamped to `payment.amount - payment.amount_refunded`.
 */
export function resolveRefundAmountPaise(input: RefundAmountInput): number {
  const paymentAmount = Number(input.paymentAmountPaise);
  const alreadyRefunded = Math.max(0, Number(input.alreadyRefundedPaise ?? 0));
  if (!Number.isFinite(paymentAmount) || !Number.isFinite(alreadyRefunded)) return 0;

  const residual = Math.max(0, Math.round(paymentAmount) - Math.round(alreadyRefunded));

  // Distinguish "not recorded" (null/undefined → legacy full-residual) from
  // "explicitly zero" (stored 0 → no refund owed). This is the F1 fix:
  // previously both paths fell into the same `stored <= 0` branch.
  const stored = input.storedRefundRupees;
  if (stored === null || stored === undefined) return residual;

  const storedNum = Number(stored);
  if (!Number.isFinite(storedNum) || storedNum < 0) return 0;
  if (storedNum === 0) return 0;

  const entitlement = toPaise(storedNum);
  if (!Number.isFinite(entitlement) || entitlement <= 0) return 0;

  const remainingEntitlement = Math.max(0, entitlement - Math.round(alreadyRefunded));
  return Math.min(residual, remainingEntitlement);
}

export interface StageRefundAmountInput extends RefundAmountInput {
  /** Provider's real fee (MDR plus tax) in paise, as reported by Razorpay. */
  providerFeePaise?: number;
  cancellationStage?: number | null;
  /** Who caused the cancellation. Only `customer` bears the gateway fee. */
  cancelledBy?: string | null;
  /** COD orders have no captured payment, so they never carry a gateway fee. */
  paymentMethod?: string | null;
}

const CUSTOMER_CANCEL_STAGES = new Set([0, 1, 2, 3]);

/**
 * Stage-aware refund amount: identical to resolveRefundAmountPaise except
 * that a customer-caused cancellation nets the payment gateway fee the
 * customer bears. Owner/admin/auto/UTF cancels refund in full; the owner
 * absorbs the fee. Stage 0 is included — the free-cancel window is free of
 * a cancellation fee, not free of the gateway fee.
 */
export function resolveStageRefundAmountPaise(input: StageRefundAmountInput): number {
  const baseAmount = resolveRefundAmountPaise(input);
  if (baseAmount <= 0) return baseAmount;
  if (input.cancelledBy !== 'customer') return baseAmount;
  if (input.paymentMethod === 'cod') return baseAmount;
  if (input.cancellationStage === null || input.cancellationStage === undefined) return baseAmount;
  const stage = Number(input.cancellationStage);
  if (!Number.isInteger(stage) || !CUSTOMER_CANCEL_STAGES.has(stage)) return baseAmount;
  const rawFee = Number(input.providerFeePaise ?? 0);
  const feePaise = Number.isFinite(rawFee) && rawFee > 0 ? Math.round(rawFee) : 0;
  return Math.max(0, baseAmount - feePaise);
}

