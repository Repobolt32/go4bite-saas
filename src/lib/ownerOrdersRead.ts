import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { OWNER_ORDER_COLUMNS, type OwnerOrderRow } from '@/lib/ownerOrderColumns';
import { sanitizeOrderSearchQuery, buildOrderSearchOrClause } from '@/lib/orderSearch';
import { isReleasedForOwner } from '@/lib/cancellation';
import { readDbNowMsOrAppClock } from '@/lib/dbClock';

export const ACTIVE_ORDER_STATUSES = [
  'confirmed',
  'preparing',
  'ready',
  'out_for_delivery',
] as const;

export type ActiveOrderStatus = (typeof ACTIVE_ORDER_STATUSES)[number];

function isActiveOrderStatus(value: string | undefined): value is ActiveOrderStatus {
  return (ACTIVE_ORDER_STATUSES as readonly string[]).includes(value ?? '');
}

export interface ReadOwnerOrdersOptions {
  statusFilter?: string;
  query?: string;
  updatedSince?: string;
}

export interface ReadOwnerOrdersResult {
  success: boolean;
  data?: OwnerOrderRow[];
  error?: string;
}

/**
 * Shared server-side reader for the owner Current Orders board.
 * Used by `GET /api/admin/orders`, the `getOrdersForOwner` action, and the
 * dashboard snapshot. Scoped to active statuses only (completed/cancelled
 * orders have their own readers), capped at 50 rows, tenant-filtered, and
 * filtered through the shared release predicate on the database clock.
 * `tenantId === null` is the apex deployment bridge.
 */
export async function readOwnerOrders(
  tenantId: string | null,
  options: ReadOwnerOrdersOptions = {},
): Promise<ReadOwnerOrdersResult> {
  let queryBuilder = supabaseAdmin
    .from('orders')
    .select(OWNER_ORDER_COLUMNS)
    .in('order_status', [...ACTIVE_ORDER_STATUSES])
    .is('deleted_at', null);
  if (tenantId) {
    queryBuilder = queryBuilder.eq('restaurant_id', tenantId);
  }

  queryBuilder = queryBuilder.order('created_at', { ascending: false }).limit(50);

  // Only an active status may narrow the list; non-active filters are ignored
  // rather than widening the query beyond active work.
  if (isActiveOrderStatus(options.statusFilter)) {
    queryBuilder = queryBuilder.eq('order_status', options.statusFilter);
  }

  if (options.updatedSince && Number.isFinite(Date.parse(options.updatedSince))) {
    queryBuilder = queryBuilder.gte('updated_at', options.updatedSince);
  }

  // Owner-dashboard search (?q=): same filter the page applies to
  // initialOrders, so the poll never clobbers a filtered view.
  const cleanQuery = sanitizeOrderSearchQuery(options.query);
  if (cleanQuery) {
    queryBuilder = queryBuilder.or(buildOrderSearchOrClause(cleanQuery));
  }

  const [{ data, error }, nowMs] = await Promise.all([
    queryBuilder,
    readDbNowMsOrAppClock(),
  ]);
  if (error) return { success: false, error: error.message };

  // Confirmed orders stay hidden until the customer's free-cancel window is
  // over, anchored on paid_at (online) / created_at (COD) — shared resolver.
  const rows = ((data ?? []) as unknown as OwnerOrderRow[]).filter(
    (order) => order.order_status !== 'confirmed' || isReleasedForOwner(order, nowMs),
  );
  return { success: true, data: rows };
}
