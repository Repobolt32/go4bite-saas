import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { buildOrderSearchOrClause, sanitizeOrderSearchQuery } from '@/lib/orderSearch';
import { getTodayIstDate } from '@/lib/reportRange';
import { isValidUUID } from '@/lib/validation';
import { logger } from '@/lib/logger';
import { normalizeOrderItems, type OrderRecord } from '@/types/orders';
import type { Json, Tables } from '@/types/database.types';

export const CANCELLED_SEARCH_PAGE_SIZE = 15;
export const CANCELLED_FETCH_CHUNK_SIZE = 200;
const MAX_PAGE = Math.floor(2_147_483_647 / CANCELLED_SEARCH_PAGE_SIZE);

export const CANCELLED_ORDER_COLUMNS =
  'id, friendly_id, order_status, created_at, updated_at, customer_name, customer_phone, delivery_address, items, total_amount, delivery_fee, payment_method, payment_status, refund_status, refunded_amount, cancelled_by, cancel_reason, customer_help_message, cancellation_stage, cancellation_refund_amount, rider_id, rider_phone';

export const CANCELLED_RETURN_COLUMNS =
  'order_id, status, created_at, confirmed_by, handed_back_at, force_closed_at, penalty_amount, penalty_reason';

export type CancelledRiderInfo = {
  name: string | null;
  phone: string | null;
};

export type CancelledOrder = Pick<
  OrderRecord,
  | 'id'
  | 'friendly_id'
  | 'order_status'
  | 'created_at'
  | 'updated_at'
  | 'customer_name'
  | 'customer_phone'
  | 'delivery_address'
  | 'items'
  | 'total_amount'
  | 'delivery_fee'
  | 'payment_method'
  | 'payment_status'
  | 'refund_status'
  | 'refunded_amount'
  | 'cancelled_by'
  | 'cancel_reason'
  | 'customer_help_message'
  | 'cancellation_stage'
  | 'cancellation_refund_amount'
  | 'rider_id'
  | 'rider_phone'
> & {
  riders: CancelledRiderInfo | null;
};

type CancelledOrderRow = Omit<CancelledOrder, 'items' | 'riders'> & {
  items: Json;
};

export type CancelledReturn = Pick<
  Tables<'order_returns'>,
  | 'order_id'
  | 'status'
  | 'created_at'
  | 'confirmed_by'
  | 'handed_back_at'
  | 'force_closed_at'
  | 'penalty_amount'
  | 'penalty_reason'
>;

export interface CancelledOrdersPage {
  orders: CancelledOrder[];
  linkedOrder: CancelledOrder | null;
  highlightedId: string | null;
  returns: Record<string, CancelledReturn>;
  query: string;
  page: number;
  nextPage: number | null;
}

export type CancelledOrdersResult =
  | { success: true; data: CancelledOrdersPage }
  | { success: false; error: string };

export interface CancelledFingerprintOrder {
  id: string;
  updated_at: string | null;
  payment_method: string | null;
  payment_status: string | null;
  refund_status: string | null;
  refunded_amount: number | null;
  cancellation_refund_amount: number | null;
}

export interface CancelledFingerprintState {
  orders: CancelledFingerprintOrder[];
  returns: Record<string, CancelledReturn>;
}

export type CancelledFingerprintStateResult =
  | { success: true; data: CancelledFingerprintState }
  | { success: false; error: string };

export interface CancelledPaymentState {
  order_status?: string | null;
  deleted_at?: string | null;
  payment_method?: string | null;
  payment_status?: string | null;
  refund_status?: string | null;
  cancellation_refund_amount?: number | string | null;
}

export interface CancelledReturnState {
  status?: string | null;
}

export function isPendingReturn(ret: CancelledReturnState | null | undefined): boolean {
  return ret?.status === 'pending';
}

/**
 * A cancelled order still needs owner attention when it has a pending food
 * return, or when an online payment owes a refund that has not been settled.
 */
export function isUnresolvedCancelledOrder(
  order: CancelledPaymentState,
  ret?: CancelledReturnState | null,
): boolean {
  if (order.order_status !== undefined && order.order_status !== 'cancelled') return false;
  if (order.deleted_at) return false;
  if (isPendingReturn(ret)) return true;

  const method = (order.payment_method ?? '').trim().toLowerCase();
  const isOnline = method !== '' && method !== 'cod';
  if (!isOnline) return false;

  const refundAmount = Number(order.cancellation_refund_amount ?? 0);
  if (!Number.isFinite(refundAmount) || refundAmount <= 0) return false;

  const paymentStatus = (order.payment_status ?? '').toLowerCase();
  const refundStatus = (order.refund_status ?? '').toLowerCase();
  if (paymentStatus === 'refunded' || refundStatus === 'refunded') return false;
  // Online payment never captured: no refund is owed. Keep the row settled;
  // a genuine late capture is reconciled separately through its webhook.
  if (
    (paymentStatus === 'pending' || paymentStatus === 'failed') &&
    refundStatus !== 'pending' &&
    refundStatus !== 'requires_refund' &&
    refundStatus !== 'processing' &&
    refundStatus !== 'failed'
  ) {
    return false;
  }

  return true;
}

/** A settled cancelled order has no pending return and no outstanding refund. */
export function isSettledCancelledOrder(
  order: CancelledPaymentState,
  ret?: CancelledReturnState | null,
): boolean {
  if (order.order_status !== undefined && order.order_status !== 'cancelled') return false;
  if (order.deleted_at) return false;
  return !isUnresolvedCancelledOrder(order, ret);
}

export function createEmptyCancelledOrdersPage(query = ''): CancelledOrdersPage {
  return {
    orders: [],
    linkedOrder: null,
    highlightedId: null,
    returns: {},
    query,
    page: 1,
    nextPage: null,
  };
}

function historyReadError(error: { message: string }): CancelledOrdersResult {
  logger.error('[readCancelledOrders]', error.message);
  return { success: false, error: 'Could not load cancelled orders' };
}

function normalizeCancelledOrder(
  row: CancelledOrderRow,
  riderMap: Map<string, CancelledRiderInfo>,
): CancelledOrder {
  const riderRecord = row.rider_id ? (riderMap.get(row.rider_id) ?? null) : null;
  return {
    ...row,
    items: normalizeOrderItems(row.items),
    riders: riderRecord,
  };
}

async function fetchReturnsForIds(
  ids: string[],
  tenantId: string | null,
): Promise<{ data: CancelledReturn[]; error: { message: string } | null }> {
  if (ids.length === 0) return { data: [], error: null };
  let query = supabaseAdmin
    .from('order_returns')
    .select(CANCELLED_RETURN_COLUMNS)
    .in('order_id', ids);
  if (tenantId) query = query.eq('restaurant_id', tenantId);
  const result = await query;
  return { data: (result.data ?? []) as CancelledReturn[], error: result.error };
}

async function fetchRidersForRows(
  rows: CancelledOrderRow[],
): Promise<{ error: { message: string } | null; map: Map<string, CancelledRiderInfo> }> {
  const riderIds = Array.from(
    new Set(rows.map((row) => row.rider_id).filter((id): id is string => Boolean(id))),
  );
  if (riderIds.length === 0) {
    return { error: null, map: new Map() };
  }
  const result = await supabaseAdmin
    .from('riders')
    .select('id, name, phone')
    .in('id', riderIds);
  const data = (result.data ?? []) as Array<{ id: unknown; name: unknown; phone: unknown }>;
  return { error: result.error, map: riderIdsToMap(data) };
}

function riderIdsToMap(
  riders: Array<{ id: unknown; name: unknown; phone: unknown }>,
): Map<string, CancelledRiderInfo> {
  return new Map(
    riders.map((rider) => [
      rider.id as string,
      {
        name: (rider.name as string | null) ?? null,
        phone: (rider.phone as string | null) ?? null,
      },
    ]),
  );
}

interface ReadTarget {
  target: string;
  targetId: string | undefined;
}

function matchTarget(
  rows: CancelledOrderRow[],
  { target, targetId }: ReadTarget,
): CancelledOrderRow | undefined {
  if (targetId) {
    return rows.find((row) => row.id.toLowerCase() === targetId);
  }
  if (target && target.length <= 64) {
    return rows.find((row) => row.friendly_id === target);
  }
  return undefined;
}

async function lookupCancelledTarget(
  { target, targetId }: ReadTarget,
  tenantId: string | null,
): Promise<{ row: CancelledOrderRow | null; error: { message: string } | null }> {
  if (!targetId && !(target && target.length <= 64)) {
    return { row: null, error: null };
  }
  let query = supabaseAdmin
    .from('orders')
    .select(CANCELLED_ORDER_COLUMNS)
    .eq('order_status', 'cancelled')
    .is('deleted_at', null);
  if (tenantId) query = query.eq('restaurant_id', tenantId);
  if (targetId) {
    query = query.eq('id', targetId);
  } else {
    query = query.eq('friendly_id', target);
  }

  // Friendly IDs repeat daily; open the newest match when bookmarking by friendly_id.
  const match = await query
    .order('created_at', { ascending: false, nullsFirst: false })
    .order('id', { ascending: false })
    .limit(1)
    ;

  if (match.error) return { row: null, error: match.error };
  return { row: match.data?.[0] ?? null, error: null };
}

function todayLowerBoundIso(today: boolean | undefined): string | undefined {
  if (!today) return undefined;
  return new Date(`${getTodayIstDate()}T00:00:00+05:30`).toISOString();
}

async function readUnresolvedCancelled(
  tenantId: string | null,
  {
    target,
    targetId,
    today,
  }: {
    target: string;
    targetId: string | undefined;
    today?: boolean;
  },
): Promise<CancelledOrdersResult> {
  const allRows: CancelledOrderRow[] = [];
  const returnsById: Record<string, CancelledReturn> = {};
  const startOfTodayIso = todayLowerBoundIso(today);

  let offset = 0;
  for (;;) {
    let chunkQuery = supabaseAdmin
      .from('orders')
      .select(CANCELLED_ORDER_COLUMNS)
      .eq('order_status', 'cancelled')
      .is('deleted_at', null);
    if (tenantId) chunkQuery = chunkQuery.eq('restaurant_id', tenantId);
    if (startOfTodayIso) {
      chunkQuery = chunkQuery.gte('created_at', startOfTodayIso);
    }
    const { data, error } = await chunkQuery
      .order('created_at', { ascending: false, nullsFirst: false })
      .order('id', { ascending: false })
      .range(offset, offset + CANCELLED_FETCH_CHUNK_SIZE - 1)
      ;
    if (error) return historyReadError(error);

    const chunk = data ?? [];
    if (chunk.length === 0) break;

    const chunkReturns = await fetchReturnsForIds(chunk.map((row) => row.id), tenantId);
    if (chunkReturns.error) return historyReadError(chunkReturns.error);
    for (const ret of chunkReturns.data) {
      returnsById[ret.order_id] = ret;
    }

    allRows.push(...chunk);
    if (chunk.length < CANCELLED_FETCH_CHUNK_SIZE) break;
    offset += CANCELLED_FETCH_CHUNK_SIZE;
  }

  const unresolvedRows = allRows.filter((row) =>
    isUnresolvedCancelledOrder(row, returnsById[row.id]),
  );

  let highlightedId: string | null = null;
  let linkedRow: CancelledOrderRow | null = null;

  const inUnresolved = matchTarget(unresolvedRows, { target, targetId });
  if (inUnresolved) {
    highlightedId = inUnresolved.id;
  } else {
    const inAll = matchTarget(allRows, { target, targetId });
    if (inAll) {
      highlightedId = inAll.id;
      linkedRow = inAll;
    } else if (targetId || (target && target.length <= 64)) {
      const lookup = await lookupCancelledTarget({ target, targetId }, tenantId);
      if (lookup.error) return historyReadError(lookup.error);
      if (lookup.row) {
        highlightedId = lookup.row.id;
        linkedRow = lookup.row;
      }
    }
  }

  const finalRows = linkedRow ? [...unresolvedRows, linkedRow] : unresolvedRows;

  // A lookup row was not part of any scanned chunk, so its return still needs loading.
  if (linkedRow && !(linkedRow.id in returnsById)) {
    const linkedReturns = await fetchReturnsForIds([linkedRow.id], tenantId);
    if (linkedReturns.error) return historyReadError(linkedReturns.error);
    for (const ret of linkedReturns.data) {
      returnsById[ret.order_id] = ret;
    }
  }

  const finalIds = new Set(finalRows.map((row) => row.id));
  const returns: Record<string, CancelledReturn> = {};
  for (const [orderId, ret] of Object.entries(returnsById)) {
    if (finalIds.has(orderId)) returns[orderId] = ret;
  }

  const riders = await fetchRidersForRows(finalRows);
  if (riders.error) return historyReadError(riders.error);

  return {
    success: true,
    data: {
      orders: unresolvedRows.map((row) => normalizeCancelledOrder(row, riders.map)),
      linkedOrder: linkedRow ? normalizeCancelledOrder(linkedRow, riders.map) : null,
      highlightedId,
      returns,
      query: '',
      page: 1,
      nextPage: null,
    },
  };
}

async function searchCancelledOrders(
  tenantId: string | null,
  {
    cleanQuery,
    currentPage,
    target,
    targetId,
    today,
  }: {
    cleanQuery: string;
    currentPage: number;
    target: string;
    targetId: string | undefined;
    today?: boolean;
  },
): Promise<CancelledOrdersResult> {
  const offset = (currentPage - 1) * CANCELLED_SEARCH_PAGE_SIZE;
  const startOfTodayIso = todayLowerBoundIso(today);

  let searchQuery = supabaseAdmin
    .from('orders')
    .select(CANCELLED_ORDER_COLUMNS)
    .eq('order_status', 'cancelled')
    .is('deleted_at', null);
  if (tenantId) searchQuery = searchQuery.eq('restaurant_id', tenantId);
  if (startOfTodayIso) {
    searchQuery = searchQuery.gte('created_at', startOfTodayIso);
  }
  const { data, error } = await searchQuery
    .or(buildOrderSearchOrClause(cleanQuery))
    .order('created_at', { ascending: false, nullsFirst: false })
    .order('id', { ascending: false })
    .range(offset, offset + CANCELLED_SEARCH_PAGE_SIZE)
    ;
  if (error) return historyReadError(error);

  const rawRows = data ?? [];
  const rows = rawRows.slice(0, CANCELLED_SEARCH_PAGE_SIZE);

  let highlightedId: string | null = null;
  let linkedRow: CancelledOrderRow | null = null;

  const inPage = matchTarget(rows, { target, targetId });
  if (inPage) {
    highlightedId = inPage.id;
  } else if (targetId || (target && target.length <= 64)) {
    const lookup = await lookupCancelledTarget({ target, targetId }, tenantId);
    if (lookup.error) return historyReadError(lookup.error);
    if (lookup.row) {
      highlightedId = lookup.row.id;
      if (!rows.some((item) => item.id === lookup.row!.id)) {
        linkedRow = lookup.row;
      }
    }
  }

  const allRows = linkedRow ? [...rows, linkedRow] : rows;
  const returnsResult = await fetchReturnsForIds(allRows.map((row) => row.id), tenantId);
  if (returnsResult.error) return historyReadError(returnsResult.error);

  const riders = await fetchRidersForRows(allRows);
  if (riders.error) return historyReadError(riders.error);

  const returns: Record<string, CancelledReturn> = Object.fromEntries(
    returnsResult.data.map((ret) => [ret.order_id, ret]),
  );

  return {
    success: true,
    data: {
      orders: rows.map((row) => normalizeCancelledOrder(row, riders.map)),
      linkedOrder: linkedRow ? normalizeCancelledOrder(linkedRow, riders.map) : null,
      highlightedId,
      returns,
      query: cleanQuery,
      page: currentPage,
      nextPage: rawRows.length > CANCELLED_SEARCH_PAGE_SIZE ? currentPage + 1 : null,
    },
  };
}

/**
 * Shared status-scoped cancelled orders reader. Call only after verifying the
 * admin session and resolving the request tenant (null = apex bridge).
 * Without a query it returns unresolved cancelled orders (pending returns /
 * outstanding refunds); with a query it searches all cancelled orders
 * (including settled) at 15 per page.
 */
export async function readCancelledOrders(
  tenantId: string | null,
  {
    query,
    page,
    order,
    orderId,
    today,
  }: {
    query?: string;
    page?: string | number;
    order?: string;
    orderId?: string;
    today?: boolean;
  } = {},
): Promise<CancelledOrdersResult> {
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
  const target = typeof order === 'string' ? order.trim() : '';
  const targetId =
    typeof orderId === 'string' && isValidUUID(orderId) ? orderId.toLowerCase() : undefined;

  if (!cleanQuery) {
    return readUnresolvedCancelled(tenantId, { target, targetId, today });
  }
  return searchCancelledOrders(tenantId, { cleanQuery, currentPage, target, targetId, today });
}

function fingerprintReadError(error: { message: string }): CancelledFingerprintStateResult {
  logger.error('[readCancelledFingerprintState]', error.message);
  return { success: false, error: 'Could not load cancelled orders' };
}

/**
 * Narrow read for the dashboard cancelled fingerprint: only currently
 * unresolved cancelled rows (pending returns or outstanding online refunds)
 * and their returns, without scanning the full cancelled history.
 */
export async function readCancelledFingerprintState(
  tenantId: string | null,
): Promise<CancelledFingerprintStateResult> {
  try {
    const returnsById: Record<string, CancelledReturn> = {};
    const pendingOrderIds = new Set<string>();

    let offset = 0;
    for (;;) {
      let returnsQuery = supabaseAdmin
        .from('order_returns')
        .select(CANCELLED_RETURN_COLUMNS)
        .eq('status', 'pending');
      if (tenantId) returnsQuery = returnsQuery.eq('restaurant_id', tenantId);
      const { data, error } = await returnsQuery
        .order('order_id', { ascending: true })
        .range(offset, offset + CANCELLED_FETCH_CHUNK_SIZE - 1)
        ;
      if (error) return fingerprintReadError(error);
      const chunk = (data ?? []) as CancelledReturn[];
      for (const ret of chunk) {
        returnsById[ret.order_id] = ret;
        pendingOrderIds.add(ret.order_id);
      }
      if (chunk.length < CANCELLED_FETCH_CHUNK_SIZE) break;
      offset += CANCELLED_FETCH_CHUNK_SIZE;
    }

    const orderMap = new Map<string, CancelledOrderRow>();
    const pendingIds = Array.from(pendingOrderIds);
    for (let i = 0; i < pendingIds.length; i += CANCELLED_FETCH_CHUNK_SIZE) {
      const ids = pendingIds.slice(i, i + CANCELLED_FETCH_CHUNK_SIZE);
      let ordersQuery = supabaseAdmin
        .from('orders')
        .select(CANCELLED_ORDER_COLUMNS)
        .in('id', ids)
        .eq('order_status', 'cancelled')
        .is('deleted_at', null);
      if (tenantId) ordersQuery = ordersQuery.eq('restaurant_id', tenantId);
      const { data, error } = await ordersQuery;
      if (error) return fingerprintReadError(error);
      for (const row of (data ?? []) as CancelledOrderRow[]) {
        orderMap.set(row.id, row);
      }
    }

    offset = 0;
    for (;;) {
      let refundsQuery = supabaseAdmin
        .from('orders')
        .select(CANCELLED_ORDER_COLUMNS)
        .eq('order_status', 'cancelled')
        .is('deleted_at', null)
        .gt('cancellation_refund_amount', 0);
      if (tenantId) refundsQuery = refundsQuery.eq('restaurant_id', tenantId);
      const { data, error } = await refundsQuery
        .order('id', { ascending: true })
        .range(offset, offset + CANCELLED_FETCH_CHUNK_SIZE - 1)
        ;
      if (error) return fingerprintReadError(error);
      const chunk = (data ?? []) as CancelledOrderRow[];
      for (const row of chunk) {
        orderMap.set(row.id, row);
      }
      if (chunk.length < CANCELLED_FETCH_CHUNK_SIZE) break;
      offset += CANCELLED_FETCH_CHUNK_SIZE;
    }

    const missingReturnIds = Array.from(orderMap.keys()).filter(
      (id) => !(id in returnsById),
    );
    for (let i = 0; i < missingReturnIds.length; i += CANCELLED_FETCH_CHUNK_SIZE) {
      const chunkReturns = await fetchReturnsForIds(
        missingReturnIds.slice(i, i + CANCELLED_FETCH_CHUNK_SIZE),
        tenantId,
      );
      if (chunkReturns.error) return fingerprintReadError(chunkReturns.error);
      for (const ret of chunkReturns.data) {
        returnsById[ret.order_id] = ret;
      }
    }

    const orders: CancelledFingerprintOrder[] = Array.from(orderMap.values())
      .filter((row) => isUnresolvedCancelledOrder(row, returnsById[row.id]))
      .map((row) => ({
        id: row.id,
        updated_at: row.updated_at ?? null,
        payment_method: row.payment_method ?? null,
        payment_status: row.payment_status ?? null,
        refund_status: row.refund_status ?? null,
        refunded_amount: row.refunded_amount ?? null,
        cancellation_refund_amount: row.cancellation_refund_amount ?? null,
      }));
    const returns: Record<string, CancelledReturn> = {};
    for (const row of orders) {
      const ret = returnsById[row.id];
      if (ret) returns[row.id] = ret;
    }

    return { success: true, data: { orders, returns } };
  } catch (error) {
    return fingerprintReadError(
      error instanceof Error ? error : { message: 'Unexpected fingerprint read failure' },
    );
  }
}
