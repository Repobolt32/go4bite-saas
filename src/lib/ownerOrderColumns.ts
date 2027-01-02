import type { Tables } from '@/types/database.types';
import type { OrderRecord } from '@/types/orders';

/**
 * Explicit columns rendered by OwnerDashboardClient, OrderCard, BellNotification,
 * and consumed by isReleasedForOwner(). Heavy unrendered blobs (e.g. route_polyline,
 * sealed handover/pickup codes, razorpay tokens) are intentionally excluded.
 */
export const OWNER_ORDER_COLUMN_LIST = [
  'id',
  'friendly_id',
  'order_status',
  'payment_method',
  'payment_status',
  'created_at',
  'paid_at',
  'updated_at',
  'deleted_at',
  'customer_name',
  'customer_phone',
  'customer_help_message',
  'delivery_address',
  'items',
  'total_amount',
  'accepted_at',
  'prep_deadline',
  'food_ready_at',
  'rider_id',
  'rider_phone',
  'rider_accepted_at',
  'rider_started_at',
  'rider_earning',
  'batch_id',
  'batch_index',
  'rapido_booked_at',
  'manual_dispatch',
  'pickup_otp_verified_at',
  'pickup_issue_at',
  'lat',
  'lng',
  'delivered_at',
  'delivery_override_at',
  'delivery_override_by',
  'delivery_override_reason',
  'cancellation_refund_amount',
] as const;

export const OWNER_ORDER_COLUMNS = OWNER_ORDER_COLUMN_LIST.join(', ');

export type OwnerOrderColumn = (typeof OWNER_ORDER_COLUMN_LIST)[number];
export type OwnerOrderRow = Pick<Tables<'orders'>, OwnerOrderColumn>;

/** Default overlap so orders exiting the 30s free-cancel window are never skipped. */
export const OWNER_CURSOR_OVERLAP_MS = 35_000;

export function resolveOrdersCursor(
  orders: ReadonlyArray<{ updated_at?: string | null }>,
  overlapMs: number = OWNER_CURSOR_OVERLAP_MS,
): string | undefined {
  let maxMs = -Infinity;
  for (const order of orders) {
    if (!order.updated_at) continue;
    const ts = Date.parse(order.updated_at);
    if (Number.isFinite(ts) && ts > maxMs) {
      maxMs = ts;
    }
  }
  if (!Number.isFinite(maxMs)) return undefined;
  return new Date(Math.max(0, maxMs - overlapMs)).toISOString();
}

export function mergeOwnerOrders(
  prev: OrderRecord[],
  incoming: OrderRecord[],
  pendingIds?: ReadonlySet<string>,
  maxCount: number = 50,
): OrderRecord[] {
  if (incoming.length === 0) return prev;

  const byId = new Map<string, OrderRecord>();
  for (const order of prev) {
    byId.set(order.id, order);
  }
  for (const order of incoming) {
    if (pendingIds?.has(order.id)) continue;
    byId.set(order.id, order);
  }

  return Array.from(byId.values())
    .sort((a, b) => {
      const ta = a.created_at ? Date.parse(a.created_at) : 0;
      const tb = b.created_at ? Date.parse(b.created_at) : 0;
      return tb - ta;
    })
    .slice(0, maxCount);
}
