import { computeBillMath, round2 } from '@/lib/billMath';
import { envFloat, envInt } from '@/lib/envNumber';
import { DEFAULT_RETURN_FORCE_CLOSE_MINUTES } from '@/lib/returnPolicy';
import {
  RELEASE_WINDOW_SECONDS,
  isReleasedToOwner,
  type ReleaseWindowOrder,
} from '@/lib/releaseWindow';

export const CANCEL_FREE_WINDOW_SECONDS = envInt('CANCEL_FREE_WINDOW_SECONDS', 30);
export const CANCELLATION_FEE = envFloat('CANCELLATION_FEE', 0);
/**
 * S2-07: an unconfirmed return auto-closes after 20 minutes by default
 * (upstream parity). One env-driven value is shared by the return card gate,
 * the manual force-close action, and the stale-return sweep so they never
 * disagree.
 */
export const RETURN_FORCE_CLOSE_MINUTES = envInt(
  'RETURN_FORCE_CLOSE_MINUTES',
  DEFAULT_RETURN_FORCE_CLOSE_MINUTES,
);

/** Stable server refusal when an owner accepts inside the release window. */
export const ORDER_NOT_RELEASED_ERROR =
  'Order is still inside the customer free-cancel window — accept it after the window ends.';

/** Stable refusal when the owner tries to cancel a confirmed order before release. */
export const CONFIRMED_CANCEL_NOT_RELEASED_ERROR =
  'This order is still inside the customer free-cancel window. You can reject or cancel it once the window ends.';

/**
 * Owner release predicate: a confirmed order is released to the owner only
 * after the customer's free-cancel window. Callers supply the authoritative
 * clock (database clock) as `nowMs`.
 */
export function isReleasedForOwner(
  order: ReleaseWindowOrder,
  nowMs: number,
  windowSeconds: number = RELEASE_WINDOW_SECONDS,
): boolean {
  return isReleasedToOwner(order, nowMs, windowSeconds);
}

export function filterReleasedForOwner<T extends ReleaseWindowOrder>(
  orders: readonly T[],
  nowMs: number,
  windowSeconds: number = RELEASE_WINDOW_SECONDS,
): T[] {
  return orders.filter((order) => isReleasedForOwner(order, nowMs, windowSeconds));
}

/** S2-07: an owner may file a return penalty within seven days of the return. */
export const RETURN_PENALTY_WINDOW_DAYS = 7;

export type CancelStage = 0 | 1 | 2 | 3;

/**
 * S1-05: the owner-configured cancellation fee is either a flat rupee amount
 * or a percentage of the discounted food subtotal (excluding GST). A fresh
 * tenant / missing / malformed setting resolves to percentage 40.
 */
export type CancellationFeeType = 'flat' | 'percentage';

export interface CancellationPolicy {
  type: CancellationFeeType;
  value: number;
}

export const DEFAULT_CANCELLATION_POLICY: Readonly<CancellationPolicy> = Object.freeze({
  type: 'percentage',
  value: 40,
});

/**
 * Who caused the cancellation. A customer cancel and the S3 customer-unreachable
 * / customer-refused outcomes are customer-caused and may charge the fee; owner,
 * admin, and auto exits are full refunds.
 */
export type CancellationActor =
  | 'customer'
  | 'customer_unreachable'
  | 'owner'
  | 'admin'
  | 'auto';

export function isCancellationFeeType(value: unknown): value is CancellationFeeType {
  return value === 'flat' || value === 'percentage';
}

/**
 * Validate an owner setting / DB row. Fail-open to percentage 40: cancellation
 * must never hard-fail (or silently charge an unknown policy) on a bad read.
 */
export function normalizeCancellationPolicy(input: unknown): CancellationPolicy {
  if (!input || typeof input !== 'object') {
    return { ...DEFAULT_CANCELLATION_POLICY };
  }
  const { type, value } = input as { type?: unknown; value?: unknown };
  if (!isCancellationFeeType(type)) {
    return { ...DEFAULT_CANCELLATION_POLICY };
  }
  // The column is nullable: `Number(null) === 0` would silently undercharge a
  // NULL row to a zero fee instead of failing open to the policy default.
  if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) {
    return { ...DEFAULT_CANCELLATION_POLICY };
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return { ...DEFAULT_CANCELLATION_POLICY };
  }
  return { type, value: round2(parsed) };
}

export interface CancellationFeeInput {
  policy: CancellationPolicy;
  stage: CancelStage;
  itemsSubtotal: number;
  discountAmount?: number;
  totalAmount: number;
  /**
   * Pre-resolved food value excluding GST. Supplied for tax-inclusive orders so
   * the percentage is not charged on embedded GST; when omitted the discounted
   * food subtotal is used directly (correct for exclusive/no-tax orders).
   */
  foodSubtotalExGst?: number;
}

/**
 * The fee actually charged for a cancellation.
 *
 * - Stage 0 (not accepted) is always free.
 * - Percentage: `discounted food subtotal × value / 100`, capped at the food
 *   subtotal so delivery and tax money are never consumed.
 * - Flat: capped at the order total so the refund never goes negative.
 */
export function computeCancellationFee(input: CancellationFeeInput): number {
  if (input.stage === 0) return 0;

  const policy = normalizeCancellationPolicy(input.policy);
  const total = Math.max(0, round2(input.totalAmount));

  if (policy.type === 'flat') {
    const flat = Math.max(0, round2(policy.value));
    return round2(Math.min(flat, total));
  }

  const foodSubtotal =
    input.foodSubtotalExGst !== undefined
      ? Math.max(0, round2(input.foodSubtotalExGst))
      : Math.max(0, round2(round2(input.itemsSubtotal) - round2(input.discountAmount ?? 0)));
  const percentageFee = round2((foodSubtotal * policy.value) / 100);
  return round2(Math.max(0, Math.min(percentageFee, foodSubtotal)));
}

export interface CancelStageInput {
  orderStatus: string | null;
  riderId: string | null;
  /** Server-recorded acceptance time. Null means the order was never accepted. */
  acceptedAt: string | null;
}

/**
 * S1-07: the stage follows the server-recorded acceptance time, not a
 * client-visible grace window.
 *   0 — not accepted (before / at the bell)
 *   1 — accepted, no rider
 *   2 — rider assigned, not picked up (dormant in S1)
 *   3 — out for delivery (dormant in S1)
 */
export function resolveCancelStage(o: CancelStageInput): CancelStage {
  if (o.orderStatus === 'out_for_delivery') return 3;
  if (o.riderId) return 2;
  if (o.acceptedAt) return 1;
  return 0;
}

export interface CancellationRefundInput {
  stage: CancelStage;
  itemsSubtotal: number;
  discountAmount?: number;
  deliveryFee?: number;
  totalAmount: number;
  taxEnabled: boolean;
  gstRate?: number;
  /** Owner policy for a customer-caused cancel after Accept. */
  policy?: CancellationPolicy | null;
  /** Actor attribution. Defaults to `customer` for backwards compatibility. */
  cancelledBy?: CancellationActor;
  /**
   * Legacy direct fee override (rupees, flat). Kept for callers that already
   * resolved a fee; policy takes precedence when supplied.
   */
  fee?: number | null;
  taxMode?: 'exclusive' | 'inclusive';
}

export interface CancellationRefund {
  refundAmount: number;
  keptDeliveryFee: number;
  foodGst: number;
  /** Fee retained by the restaurant for this cancellation (0 at stage 0). */
  cancellationFee: number;
}

/** Display-ready refund breakdown for the customer's pre-cancel confirmation. */
export interface CancelRefundPreview extends CancellationRefund {
  stage: CancelStage;
  totalAmount: number;
  /** Optional itemised bill fields for the pre-cancel confirmation sheet. */
  itemsSubtotal?: number;
  discountAmount?: number;
  deliveryFee?: number;
  taxEnabled?: boolean;
  taxRate?: number;
}

function resolveAppliedFee(
  input: CancellationRefundInput,
  foodGst: number,
  taxMode: 'exclusive' | 'inclusive',
): number {
  const total = Math.max(0, round2(input.totalAmount));
  const actor = input.cancelledBy ?? 'customer';

  // Only a customer-caused cancel can charge the policy fee. Owner reject,
  // Unable-to-Fulfil, dashboard/admin cancel, and auto-cancel are full refunds.
  // S3 customer-unreachable/refused is customer-caused (ADR-0009/0012).
  if (actor !== 'customer' && actor !== 'customer_unreachable') return 0;

  if (input.policy) {
    const discountedFood = round2(
      round2(input.itemsSubtotal) - round2(input.discountAmount ?? 0),
    );
    // Tax-inclusive prices carry GST inside the subtotal; the ticket charges the
    // percentage on food value excluding GST. Exclusive prices are already net.
    const foodSubtotalExGst =
      taxMode === 'inclusive' && input.taxEnabled
        ? round2(discountedFood - round2(foodGst))
        : undefined;
    return computeCancellationFee({
      policy: input.policy,
      stage: input.stage,
      itemsSubtotal: input.itemsSubtotal,
      discountAmount: input.discountAmount,
      totalAmount: input.totalAmount,
      foodSubtotalExGst,
    });
  }

  const rawFee = input.fee ?? CANCELLATION_FEE;
  const configuredFee = Number.isFinite(rawFee) ? Math.max(0, round2(rawFee)) : 0;
  return round2(Math.min(configuredFee, total));
}

export function computeCancellationRefund(input: CancellationRefundInput): CancellationRefund {
  const total = Math.max(0, round2(input.totalAmount));
  const delivery = Math.max(0, round2(input.deliveryFee ?? 0));
  const taxMode = input.taxMode ?? 'inclusive';

  let foodGst = 0;
  if (taxMode === 'exclusive') {
    const bill = computeBillMath({
      itemsSubtotal: input.itemsSubtotal,
      discountAmount: input.discountAmount,
      deliveryFee: input.deliveryFee,
      totalAmount: input.totalAmount,
      taxEnabled: input.taxEnabled,
      gstRate: input.gstRate,
    });
    foodGst = bill.taxTotal;
  } else if (input.taxEnabled) {
    const taxable = round2(round2(input.itemsSubtotal) - round2(input.discountAmount ?? 0));
    const rate = Number(input.gstRate) > 0 ? Number(input.gstRate) : 5;
    foodGst = round2((taxable * rate) / (100 + rate));
  }

  const appliedFee = resolveAppliedFee(input, foodGst, taxMode);
  const afterFee = Math.max(0, round2(total - appliedFee));

  if (input.stage === 0) {
    return { refundAmount: total, keptDeliveryFee: 0, foodGst, cancellationFee: 0 };
  }
  if (input.stage === 1 || input.stage === 2) {
    return { refundAmount: afterFee, keptDeliveryFee: 0, foodGst, cancellationFee: appliedFee };
  }
  // ADR-0012: at stage 3 the only deductions are the cancellation fee and the
  // delivery fee (paid once to the rider). Food GST is never subtracted, in
  // either tax mode — `foodGst` is reported for display only.
  const keptDeliveryFee = round2(Math.min(delivery, afterFee));
  return {
    refundAmount: Math.max(0, round2(afterFee - keptDeliveryFee)),
    keptDeliveryFee,
    foodGst,
    cancellationFee: appliedFee,
  };
}

export interface OrderCancellationInput {
  orderStatus: string | null;
  riderId: string | null;
  acceptedAt: string | null;
  items: Array<{ price?: number | null; quantity?: number | null }> | null | undefined;
  discountAmount?: number | null;
  deliveryFee?: number | null;
  totalAmount?: number | null;
  taxEnabled: boolean;
  gstRate?: number | null;
  policy?: CancellationPolicy | null;
  cancelledBy?: CancellationActor;
  fee?: number | null;
  /** Optional pre-resolved stage, so a caller can fetch tax config only for stages 2-3. */
  stage?: CancelStage;
  taxMode?: 'exclusive' | 'inclusive';
}

export interface OrderCancellation {
  stage: CancelStage;
  /** Fee retained by the restaurant (0 at stage 0 or for non-customer actors). */
  cancellationFee: number;
  refundAmount: number;
}

export function computeOrderCancellation(input: OrderCancellationInput): OrderCancellation {
  const stage = input.stage ?? resolveCancelStage({
    orderStatus: input.orderStatus,
    riderId: input.riderId,
    acceptedAt: input.acceptedAt,
  });

  const itemsSubtotal = round2(
    (input.items ?? []).reduce(
      (sum, item) => sum + Number(item?.price ?? 0) * Number(item?.quantity ?? 0),
      0,
    ),
  );

  const refund = computeCancellationRefund({
    stage,
    itemsSubtotal,
    discountAmount: Number(input.discountAmount ?? 0),
    deliveryFee: Number(input.deliveryFee ?? 0),
    totalAmount: Number(input.totalAmount ?? 0),
    taxEnabled: input.taxEnabled,
    gstRate: Number(input.gstRate ?? 0),
    policy: input.policy ?? null,
    cancelledBy: input.cancelledBy ?? 'customer',
    fee: input.fee ?? undefined,
    taxMode: input.taxMode ?? 'inclusive',
  });

  return {
    stage,
    cancellationFee: refund.cancellationFee,
    refundAmount: refund.refundAmount,
  };
}

export interface CancellationPolicyCopyInput {
  freeWindowSeconds: number;
  feeType: CancellationFeeType;
  feeValue: number;
}

/**
 * Formats the checkout cancellation policy copy from server-resolved tenant fee
 * settings and the deployment free-window configuration.
 */
export function cancellationPolicyCopy(input: CancellationPolicyCopyInput): string {
  const seconds = Number.isFinite(input.freeWindowSeconds)
    ? Math.max(0, Math.floor(input.freeWindowSeconds))
    : 0;
  const policy = normalizeCancellationPolicy({
    type: input.feeType,
    value: input.feeValue,
  });

  const preAccept =
    seconds > 0
      ? `Free cancellation within ${seconds} seconds before the restaurant accepts.`
      : 'Free cancellation applies only before the restaurant accepts.';

  const postAccept =
    policy.value > 0
      ? `After acceptance, a ${policy.type === 'flat' ? `₹${policy.value}` : `${policy.value}% of food value`} cancellation fee applies, and the delivery fee is retained once the order is out for delivery.`
      : 'After acceptance, no cancellation fee is charged, though the delivery fee is retained once the order is out for delivery.';

  const fullRefundActors =
    'Owner, admin, and unaccepted-timeout cancellations are fully refunded.';

  return `${preAccept} ${postAccept} ${fullRefundActors}`;
}
