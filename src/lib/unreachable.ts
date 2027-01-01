import {
  computeOrderCancellation,
  type CancellationPolicy,
} from '@/lib/cancellation';

/**
 * S3: customer-unreachable protocol rules.
 *
 * These are the state and money rules the rider, owner, and cron paths share.
 * They are pure so the wait, the batch exception, and the COD zeroing can be
 * unit-tested without a database; the live-database suite exercises the same
 * rules at the RPC/action boundary.
 */

/**
 * #214: the customer-unavailable wait is a fixed seven minutes (previously
 * five), anchored on when the rider starts the wait (arrival + >=1 call).
 * Not owner-tunable. Kept as the legacy export for existing callers.
 */
export const UNREACHABLE_WAIT_MINUTES = 7;

/** Same pin tolerance and fix age as the existing delivery proof. */
export const UNREACHABLE_ARRIVAL_TOLERANCE_KM = 0.2;
export const UNREACHABLE_FIX_MAX_AGE_MS = 60_000;

export type UnreachableReportKind = 'unreachable' | 'refused';
export type UnreachableReportStatus =
  | 'open'
  | 'reached'
  | 'cancelled'
  | 'leave_at_door'
  | 'owner_resolved';

export interface ReportLike {
  status: string | null;
  report_kind?: string | null;
  reported_at?: string | null;
  first_call_at?: string | null;
  cancel_due_at?: string | null;
}

/** A call tap opens the row before the formal report; only a reported row is
 *  actionable. */
export function isReportedOpenReport(report: ReportLike | null | undefined): boolean {
  return report?.status === 'open' && report.reported_at != null;
}

export function isCallOnlyReport(report: ReportLike | null | undefined): boolean {
  return report?.status === 'open' && report.reported_at == null;
}

export function normalizeReportKind(value: unknown): UnreachableReportKind {
  return value === 'refused' ? 'refused' : 'unreachable';
}

export function isUnreachableReportKind(value: unknown): value is UnreachableReportKind {
  return value === 'unreachable' || value === 'refused';
}

/** The fixed seven-minute wait, anchored on the wait start (previously five). */
export function computeUnreachableDeadline(
  firstCallAt: Date | string,
  waitMinutes: number = UNREACHABLE_WAIT_MINUTES,
): Date | null {
  const base = firstCallAt instanceof Date ? firstCallAt : new Date(firstCallAt);
  const ms = base.getTime();
  if (!Number.isFinite(ms)) return null;
  const minutes = Number.isFinite(waitMinutes) && waitMinutes > 0 ? waitMinutes : UNREACHABLE_WAIT_MINUTES;
  return new Date(ms + minutes * 60_000);
}

export function isDeadlineDue(deadline: string | Date | null | undefined, now: Date = new Date()): boolean {
  if (deadline == null) return false;
  const ms = (deadline instanceof Date ? deadline : new Date(deadline)).getTime();
  return Number.isFinite(ms) && ms <= now.getTime();
}

/**
 * The batch stop-2 exception is deliberately narrow: stop 1 must be delivered
 * OR have an open, formally reported customer-unreachable report in the same
 * batch. A call tap alone is not enough.
 */
export function canDeliverSecondStop(
  firstStopStatus: string | null | undefined,
  firstStopHasOpenReport: boolean,
): boolean {
  return firstStopStatus === 'delivered' || firstStopHasOpenReport;
}

/**
 * A batch stop-1 return waits for the survivor to be delivered. Every other
 * return starts its clock at creation.
 */
export function resolveReturnClockStart(input: {
  batchId: string | null | undefined;
  batchIndex: number | null | undefined;
  survivorStatus: string | null | undefined;
  now?: Date;
}): string | null {
  const now = input.now ?? new Date();
  if (!input.batchId || input.batchIndex !== 1) return now.toISOString();
  // Any sibling stop that has not been delivered defers the clock. When the
  // survivor is delivered the delivery RPC stamps the clock.
  if (input.survivorStatus === 'delivered') return now.toISOString();
  return null;
}

export interface PinProofInput {
  riderLat: number | null | undefined;
  riderLng: number | null | undefined;
  fixUpdatedAt: string | Date | null | undefined;
  orderLat: number | null | undefined;
  orderLng: number | null | undefined;
  now?: Date;
  maxAgeMs?: number;
  toleranceKm?: number;
  distanceKm: (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => number;
}

export type PinProofResult = { ok: true; lat: number; lng: number } | { ok: false; error: string };

/**
 * A call tap, a report, and leave-at-door all require a fresh, plausible fix at
 * the delivery pin. A stale or missing fix fails closed with an actionable
 * message; the owner manual-resolution path is the escape hatch.
 */
export function validatePinProof(input: PinProofInput): PinProofResult {
  const now = input.now ?? new Date();
  const maxAge = input.maxAgeMs ?? UNREACHABLE_FIX_MAX_AGE_MS;
  const tolerance = input.toleranceKm ?? UNREACHABLE_ARRIVAL_TOLERANCE_KM;

  const fixMs =
    input.fixUpdatedAt == null
      ? Number.NaN
      : (input.fixUpdatedAt instanceof Date
          ? input.fixUpdatedAt
          : new Date(input.fixUpdatedAt)
        ).getTime();
  if (!Number.isFinite(fixMs) || now.getTime() - fixMs > maxAge) {
    return { ok: false, error: 'Location is stale — refresh your GPS and try again.' };
  }

  const { riderLat, riderLng, orderLat, orderLng } = input;
  if (
    typeof riderLat !== 'number' ||
    typeof riderLng !== 'number' ||
    !Number.isFinite(riderLat) ||
    !Number.isFinite(riderLng) ||
    riderLat < -90 ||
    riderLat > 90 ||
    riderLng < -180 ||
    riderLng > 180 ||
    typeof orderLat !== 'number' ||
    typeof orderLng !== 'number' ||
    !Number.isFinite(orderLat) ||
    !Number.isFinite(orderLng)
  ) {
    return { ok: false, error: 'Location is unavailable — enable GPS and try again.' };
  }

  const km = input.distanceKm(
    { lat: riderLat, lng: riderLng },
    { lat: orderLat, lng: orderLng },
  );
  if (!Number.isFinite(km) || km > tolerance) {
    return { ok: false, error: 'You are not at the delivery address.' };
  }

  return { ok: true, lat: riderLat, lng: riderLng };
}

export interface LeaveAtDoorInput {
  tenantEnabled: boolean;
  ownerAuthorized: boolean;
  paymentMethod: string | null | undefined;
  orderStatus: string | null | undefined;
}

export function canUseLeaveAtDoor(input: LeaveAtDoorInput): { allowed: boolean; error?: string } {
  if (input.paymentMethod === 'cod') {
    return { allowed: false, error: 'Leave at door is prepaid only.' };
  }
  if (input.orderStatus !== 'out_for_delivery') {
    return { allowed: false, error: 'Order must be out for delivery.' };
  }
  if (!input.tenantEnabled && !input.ownerAuthorized) {
    return { allowed: false, error: 'Leave at door is not enabled for this restaurant.' };
  }
  return { allowed: true };
}

/**
 * COD is forced to zero fee and zero refund, the rider is still paid, and a
 * COD unreachable/refusal makes the phone prepaid-only at that tenant. A
 * refusal follows the same money.
 */
export function shouldSetPrepaidOnly(input: {
  paymentMethod: string | null | undefined;
  reportKind: UnreachableReportKind;
}): boolean {
  return input.paymentMethod === 'cod';
}

export interface UnreachableMoneyInput {
  paymentMethod: string | null | undefined;
  policy: CancellationPolicy | null;
  items: Array<{ price?: number | null; quantity?: number | null }> | null | undefined;
  discountAmount?: number | string | null;
  deliveryFee?: number | string | null;
  totalAmount?: number | string | null;
  taxEnabled: boolean;
  gstRate?: number | string | null;
  taxMode?: 'exclusive' | 'inclusive';
}

export interface UnreachableMoney {
  cancellationFee: number;
  refundAmount: number;
  riderPay: number;
  keptDeliveryFee: number;
}

/**
 * S3 money: customer-unreachable is customer-caused and always stage 3.
 * Prepaid refund = captured − cancellation fee − delivery fee (gateway fee and
 * food GST are never deducted). COD has no fee and no refund but still pays the
 * rider the stored delivery fee once.
 */
export function computeUnreachableMoney(input: UnreachableMoneyInput): UnreachableMoney {
  const deliveryFee = Math.max(0, Number(input.deliveryFee ?? 0) || 0);
  const riderPay = Number.isFinite(deliveryFee) ? deliveryFee : 0;

  if (input.paymentMethod === 'cod') {
    return { cancellationFee: 0, refundAmount: 0, riderPay, keptDeliveryFee: riderPay };
  }

  const cancellation = computeOrderCancellation({
    orderStatus: 'out_for_delivery',
    riderId: 'rider',
    acceptedAt: null,
    items: input.items ?? [],
    discountAmount: Number(input.discountAmount ?? 0),
    deliveryFee,
    totalAmount: Number(input.totalAmount ?? 0),
    taxEnabled: input.taxEnabled,
    gstRate: Number(input.gstRate ?? 0),
    policy: input.policy,
    cancelledBy: 'customer_unreachable',
    stage: 3,
    taxMode: input.taxMode ?? 'inclusive',
  });

  return {
    cancellationFee: cancellation.cancellationFee,
    refundAmount: cancellation.refundAmount,
    riderPay,
    keptDeliveryFee: riderPay,
  };
}

/** Stable customer-facing checkout refusals. */
export const COD_DISABLED_ERROR =
  'Cash on delivery is not available at this restaurant. Please pay online.';
export const PREPAID_ONLY_ERROR =
  'Cash on delivery is not available for this phone at this restaurant. Please pay online or contact the restaurant.';
