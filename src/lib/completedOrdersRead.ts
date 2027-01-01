import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { buildOrderSearchOrClause, sanitizeOrderSearchQuery } from '@/lib/orderSearch';
import {
  CANCELLED_RETURN_COLUMNS,
  isSettledCancelledOrder,
  type CancelledReturn,
} from '@/lib/cancelledOrdersRead';
import { getIstDayBoundsUtc, resolveReportRange } from '@/lib/reportRange';
import { logger } from '@/lib/logger';
import { normalizeOrderItems, type OrderRecord } from '@/types/orders';
import type { Json } from '@/types/database.types';

export const ALL_ORDERS_PAGE_SIZE = 15;
export const ALL_ORDERS_FETCH_CHUNK_SIZE = 200;
const MAX_PAGE = Math.floor(2_147_483_647 / ALL_ORDERS_PAGE_SIZE);

export const COMPLETED_ORDER_COLUMNS =
  'id, friendly_id, order_status, created_at, delivered_at, auto_completed_at, customer_name, customer_phone, delivery_address, items, total_amount, payment_method, payment_status, refund_status, refunded_amount, cancelled_by, cancellation_refund_amount, cancellation_stage, rider_id, rider_phone, manual_dispatch, delivery_override_at';

export type CompletedRiderInfo = {
  name: string | null;
  phone: string | null;
};

export type CompletedOrder = Pick<
  OrderRecord,
  | 'id'
  | 'friendly_id'
  | 'order_status'
  | 'created_at'
  | 'delivered_at'
  | 'auto_completed_at'
  | 'customer_name'
  | 'customer_phone'
  | 'delivery_address'
  | 'items'
  | 'total_amount'
  | 'payment_method'
  | 'payment_status'
  | 'rider_id'
  | 'rider_phone'
  | 'manual_dispatch'
  | 'delivery_override_at'
  | 'cancelled_by'
  | 'cancellation_refund_amount'
  | 'cancellation_stage'
  | 'refund_status'
> & {
  riders: CompletedRiderInfo | null;
  refunded_amount?: number | null;
};

type CompletedOrderRow = Omit<CompletedOrder, 'items' | 'riders'> & {
  items: Json;
};

export interface CompletedOrdersPage {
  orders: CompletedOrder[];
  query: string;
  page: number;
  nextPage: number | null;
  start?: string;
  end?: string;
}

export type AllOrdersPage = CompletedOrdersPage;

export type CompletedOrdersResult =
  | { success: true; data: CompletedOrdersPage }
  | { success: false; error: string };

export function createEmptyCompletedOrdersPage(
  query = '',
  start?: string,
  end?: string,
): CompletedOrdersPage {
  const page: CompletedOrdersPage = {
    orders: [],
    query,
    page: 1,
    nextPage: null,
  };
  if (start !== undefined) page.start = start;
  if (end !== undefined) page.end = end;
  return page;
}

function normalizeCompletedOrder(
  row: CompletedOrderRow,
  riderMap: Map<string, CompletedRiderInfo>,
): CompletedOrder {
  const riderRecord = row.rider_id ? (riderMap.get(row.rider_id) ?? null) : null;
  return {
    id: row.id,
    friendly_id: row.friendly_id,
    order_status: row.order_status,
    created_at: row.created_at,
    delivered_at: row.delivered_at,
    auto_completed_at: row.auto_completed_at ?? null,
    customer_name: row.customer_name,
    customer_phone: row.customer_phone,
    delivery_address: row.delivery_address,
    items: normalizeOrderItems(row.items),
    total_amount: row.total_amount,
    payment_method: row.payment_method,
    payment_status: row.payment_status,
    refund_status: row.refund_status ?? null,
    refunded_amount: row.refunded_amount ?? null,
    cancelled_by: row.cancelled_by ?? null,
    cancellation_refund_amount: row.cancellation_refund_amount ?? null,
    cancellation_stage: row.cancellation_stage ?? null,
    rider_id: row.rider_id,
    rider_phone: row.rider_phone,
    manual_dispatch: row.manual_dispatch,
    delivery_override_at: row.delivery_override_at,
    riders: riderRecord,
  };
}

function completedReadError(error: { message: string }): CompletedOrdersResult {
  logger.error('[readCompletedOrders]', error.message);
  return { success: false, error: 'Could not load completed orders' };
}

/**
 * Shared All Orders reader: non-deleted delivered orders plus settled
 * cancelled orders (no pending return, refund settled or no refund due),
 * newest placed first, 15 per page, tenant-filtered, defaulting to the last 7
 * IST days. Call only after verifying the admin session and resolving the
 * request tenant (null = apex bridge).
 */
export async function readCompletedOrders(
  tenantId: string | null,
  {
    query,
    page,
    start,
    end,
  }: {
    query?: string;
    page?: string | number;
    start?: string;
    end?: string;
  } = {},
): Promise<CompletedOrdersResult> {
  const requestedPage =
    typeof page === 'number'
      ? page
      : typeof page === 'string'
        ? Number(page)
        : 1;
  const currentPage =
    Number.isInteger(requestedPage) && requestedPage > 0 && requestedPage <= MAX_PAGE
      ? requestedPage
      : 1;
  const cleanQuery = sanitizeOrderSearchQuery(typeof query === 'string' ? query : undefined);

  const range = resolveReportRange({
    start: typeof start === 'string' && start ? start : undefined,
    end: typeof end === 'string' && end ? end : undefined,
  });
  const { startIso, endExclusiveIso } = getIstDayBoundsUtc(range.start, range.end);

  const buildOrdersQuery = () => {
    let base = supabaseAdmin
      .from('orders')
      .select(COMPLETED_ORDER_COLUMNS)
      .in('order_status', ['delivered', 'cancelled'])
      .is('deleted_at', null)
      .gte('created_at', startIso)
      .lt('created_at', endExclusiveIso);
    if (tenantId) base = base.eq('restaurant_id', tenantId);
    return cleanQuery ? base.or(buildOrderSearchOrClause(cleanQuery)) : base;
  };

  // Scan raw rows from the beginning and keep only settled membership so page
  // boundaries are computed over rendered rows, not over raw cancelled rows.
  const pageStart = (currentPage - 1) * ALL_ORDERS_PAGE_SIZE;
  const neededMatched = pageStart + ALL_ORDERS_PAGE_SIZE + 1;
  const matched: CompletedOrderRow[] = [];
  const returnsById: Record<string, CancelledReturn> = {};
  let offset = 0;
  let firstChunk = true;

  for (;;) {
    const limit = firstChunk ? ALL_ORDERS_PAGE_SIZE + 1 : ALL_ORDERS_FETCH_CHUNK_SIZE;
    const { data, error } = await buildOrdersQuery()
      .order('created_at', { ascending: false, nullsFirst: false })
      .order('id', { ascending: false })
      .range(offset, offset + limit - 1)
      ;
    if (error) return completedReadError(error);

    const chunk = data ?? [];
    const cancelledIds = chunk
      .filter((row) => row.order_status === 'cancelled')
      .map((row) => row.id);
    if (cancelledIds.length > 0) {
      let returnsQuery = supabaseAdmin
        .from('order_returns')
        .select(CANCELLED_RETURN_COLUMNS)
        .in('order_id', cancelledIds);
      if (tenantId) returnsQuery = returnsQuery.eq('restaurant_id', tenantId);
      const returnsResult = await returnsQuery;
      if (returnsResult.error) return completedReadError(returnsResult.error);
      for (const ret of (returnsResult.data ?? []) as CancelledReturn[]) {
        returnsById[ret.order_id] = ret;
      }
    }

    for (const row of chunk) {
      if (row.order_status === 'delivered') {
        matched.push(row);
      } else if (
        row.order_status === 'cancelled' &&
        isSettledCancelledOrder(row, returnsById[row.id])
      ) {
        matched.push(row);
      }
    }

    if (matched.length >= neededMatched) break;
    if (chunk.length < limit) break;
    offset += limit;
    firstChunk = false;
  }

  const rows = matched.slice(pageStart, pageStart + ALL_ORDERS_PAGE_SIZE);
  const riderIds = Array.from(
    new Set(rows.map((row) => row.rider_id).filter((id): id is string => Boolean(id))),
  );

  const ridersResult =
    riderIds.length > 0
      ? await supabaseAdmin.from('riders').select('id, name, phone').in('id', riderIds)
      : { data: [], error: null };

  if (ridersResult.error) return completedReadError(ridersResult.error);

  const riderMap = new Map<string, CompletedRiderInfo>(
    (ridersResult.data ?? []).map((rider) => [
      rider.id as string,
      { name: (rider.name as string | null) ?? null, phone: (rider.phone as string | null) ?? null },
    ]),
  );

  return {
    success: true,
    data: {
      orders: rows.map((row) => normalizeCompletedOrder(row, riderMap)),
      query: cleanQuery,
      page: currentPage,
      nextPage: matched.length > pageStart + ALL_ORDERS_PAGE_SIZE ? currentPage + 1 : null,
      start: range.start,
      end: range.end,
    },
  };
}
