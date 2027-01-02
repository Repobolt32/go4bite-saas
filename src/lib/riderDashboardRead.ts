import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { logger } from '@/lib/logger';
import { pickActiveRiderMembership } from '@/lib/riderMembership';
import {
  DEFAULT_RIDER_PAYOUT,
  computeSettlementBreakdown,
  payoutConfigFromRow,
  resolveOrderDisplayEarning,
  type RiderPayoutConfig,
} from '@/lib/riderPayout';
import { getRiderPayoutConfig } from '@/lib/riderPayoutConfig';
import { tenantDb } from '@/lib/tenantDb';
import { withTimeout } from '@/lib/withTimeout';
import { getCurrentWeekRange } from '@/lib/weekRange';
import {
  toCustomerUnavailableCaseSummary,
  type CustomerUnavailableCaseRow,
  type CustomerUnavailableCaseSummary,
} from '@/lib/customerUnavailable';

export const RIDER_DB_TIMEOUT_MS = 6_000;

/** The rider's active membership decides which tenant's returns are theirs. */
export async function riderActiveTenantId(riderId: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from('riders')
    .select('rider_memberships(id, restaurant_id, status)')
    .eq('id', riderId)
    .single();
  if (error || !data) return null;
  return pickActiveRiderMembership(
    (data as { rider_memberships?: unknown }).rider_memberships
  )?.restaurantId ?? null;
}

export interface RiderPendingReturn {
  returnId: string;
  orderId: string;
  createdAt: string | null;
  /** Identity fields are exposed only for the assigned rider's pending return. */
  friendlyId?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  deliveryAddress?: string | null;
  cancelledBy?: string | null;
  cancelReason?: string | null;
}

interface PendingReturnOrderJoin {
  friendly_id?: string | null;
  customer_name?: string | null;
  customer_phone?: string | null;
  delivery_address?: string | null;
  cancelled_by?: string | null;
  cancel_reason?: string | null;
}

/** Post-auth read of pending returns (extracted so the dashboard verifies once). */
export async function fetchPendingReturns(
  riderId: string
): Promise<RiderPendingReturn[]> {
  const tenantId = await riderActiveTenantId(riderId);
  if (!tenantId) return [];

  const { data, error } = await tenantDb(tenantId)
    .select(
      'order_returns',
      'id, order_id, created_at, orders(friendly_id, customer_name, customer_phone, delivery_address, cancelled_by, cancel_reason)',
    )
    .eq('rider_id', riderId)
    .eq('status', 'pending');
  if (error) {
    logger.error('Failed to fetch rider pending returns:', error);
    throw new Error(`rider pending returns read failed: ${error.message}`);
  }
  if (!data) return [];
  return (data as unknown as Array<Record<string, unknown>>).map((r) => {
    const joined = Array.isArray(r.orders)
      ? (r.orders[0] as PendingReturnOrderJoin | undefined)
      : (r.orders as PendingReturnOrderJoin | null | undefined);
    const base: RiderPendingReturn = {
      returnId: String(r.id),
      orderId: String(r.order_id),
      createdAt: (r.created_at as string | null) ?? null,
    };
    if (!joined) return base;
    return {
      ...base,
      friendlyId: joined.friendly_id ?? null,
      customerName: joined.customer_name ?? null,
      customerPhone: joined.customer_phone ?? null,
      deliveryAddress: joined.delivery_address ?? null,
      cancelledBy: joined.cancelled_by ?? null,
      cancelReason: joined.cancel_reason ?? null,
    };
  });
}

export interface RiderStats {
  totalDeliveries: number;
  totalEarnings: number;
  todayDeliveries: number;
  todayEarnings: number;
  todayDistanceKm: number;
  weekDeliveries: number;
  weekEarnings: number;
}

function istDateKey(iso: string): string {
  const indiaTime = new Date(new Date(iso).getTime() + 5.5 * 60 * 60 * 1000);
  const yyyy = indiaTime.getUTCFullYear();
  const mm = String(indiaTime.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(indiaTime.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Post-auth stats computation (extracted so getRiderDashboardData can reuse it).
 * Earnings mirror the rider Earnings/settlement breakdown (#155): delivered
 * legs plus cancelled-after-pickup legs that are payable under the saas
 * settlement policy (stage 3, or owner UTF stage 2 with utf_at). Cancelled legs
 * are windowed by updated_at because cancellation clears delivered_at. Return
 * legs are never paid (ADR-0003/0005), so no return-leg pay is included.
 */
export async function computeRiderStats(riderId: string, tenantId: string): Promise<RiderStats> {
  // IST midnight and Monday 00:00 IST boundaries (matching getRiderEarningHistory).
  const now = new Date();
  const todayKey = istDateKey(now.toISOString());
  const todayStartMs = new Date(`${todayKey}T00:00:00+05:30`).getTime();

  const { weekStart } = getCurrentWeekRange(now);
  const weekStartIso = new Date(`${weekStart}T00:00:00+05:30`).toISOString();
  const weekStartMs = new Date(weekStartIso).getTime();
  const nextWeekStartMs = weekStartMs + 7 * 24 * 60 * 60 * 1000;
  const nextWeekStartIso = new Date(nextWeekStartMs).toISOString();

  // All three reads are independent: one DB round trip instead of two.
  const [riderRes, deliveredRes, cancelledRes] = await Promise.all([
    supabaseAdmin
      .from('riders')
      .select('total_deliveries, total_earnings')
      .eq('id', riderId)
      .single(),
    supabaseAdmin
      .from('orders')
      .select('rider_earning, distance_km, delivered_at')
      .is('deleted_at', null)
      .eq('rider_id', riderId)
      .eq('restaurant_id', tenantId)
      .eq('order_status', 'delivered')
      .lt('delivered_at', nextWeekStartIso)
      .gte('delivered_at', weekStartIso),
    supabaseAdmin
      .from('orders')
      .select('rider_earning, updated_at, cancellation_stage, utf_at')
      .is('deleted_at', null)
      .eq('rider_id', riderId)
      .eq('restaurant_id', tenantId)
      .eq('order_status', 'cancelled')
      .not('cancellation_stage', 'is', null)
      .lt('updated_at', nextWeekStartIso)
      .gte('updated_at', weekStartIso),
  ]);

  if (riderRes.error) {
    throw new Error(`rider stats: riders read failed: ${riderRes.error.message}`);
  }
  if (deliveredRes.error) {
    throw new Error(`rider stats: week delivered orders read failed: ${deliveredRes.error.message}`);
  }
  if (cancelledRes.error) {
    throw new Error(`rider stats: week cancelled orders read failed: ${cancelledRes.error.message}`);
  }

  const inWeek = (iso: string | null | undefined): boolean => {
    if (!iso) return false;
    const ms = Date.parse(iso);
    return !Number.isNaN(ms) && ms >= weekStartMs && ms < nextWeekStartMs;
  };
  const isToday = (iso: string | null | undefined): boolean => {
    if (!iso) return false;
    const ms = Date.parse(iso);
    return !Number.isNaN(ms) && ms >= todayStartMs && ms < nextWeekStartMs && istDateKey(iso) === todayKey;
  };

  type StatsDeliveredRow = {
    rider_earning: number | null;
    distance_km: number | null;
    delivered_at: string | null;
  };
  type StatsCancelledRow = {
    rider_earning: number | null;
    updated_at: string | null;
    cancellation_stage: number | string | null;
    utf_at: string | null;
  };

  const weekDelivered = (deliveredRes.data ?? []) as StatsDeliveredRow[];
  const weekCancelled = ((cancelledRes.data ?? []) as StatsCancelledRow[]).filter(
    (o) => Number(o.rider_earning ?? 0) > 0 && inWeek(o.updated_at),
  );

  const todayDelivered = weekDelivered.filter((o) => isToday(o.delivered_at));
  const todayCancelled = weekCancelled.filter((o) => isToday(o.updated_at));

  const needsPayoutFallback = weekDelivered.some(
    (o) => o.rider_earning == null && o.distance_km != null,
  );
  const payoutConfig = needsPayoutFallback ? await getRiderPayoutConfig(tenantId) : undefined;

  const weekBreakdown = computeSettlementBreakdown(
    weekDelivered,
    weekCancelled,
    [],
    payoutConfig,
  );
  const todayBreakdown = computeSettlementBreakdown(
    todayDelivered,
    todayCancelled,
    [],
    payoutConfig,
  );

  const todayDistance = todayDelivered.reduce((sum, o) => sum + (o.distance_km || 0), 0);

  const rider = riderRes.data;
  return {
    totalDeliveries: rider?.total_deliveries || 0,
    totalEarnings: rider?.total_earnings || 0,
    todayDeliveries: todayDelivered.length,
    todayEarnings: todayBreakdown.deliveredEarnings + todayBreakdown.cancelledLegEarnings,
    todayDistanceKm: Math.round(todayDistance * 10) / 10,
    weekDeliveries: weekDelivered.length,
    weekEarnings: weekBreakdown.deliveredEarnings + weekBreakdown.cancelledLegEarnings,
  };
}

export const RIDER_ACTIVE_ORDER_COLUMNS =
  'id, friendly_id, order_status, customer_name, customer_phone, delivery_address, distance_km, rider_earning, lat, lng, manual_dispatch, batch_id, batch_index, rider_accepted_at, rider_id, delivery_code_required, payment_method, created_at, pickup_otp_verified_at, rider_started_at, pickup_issue_at, customer_arrival_at, customer_arrival_lat, customer_arrival_lng';

const RIDER_ACTIVE_ORDER_KEYS = [
  'id',
  'friendly_id',
  'order_status',
  'customer_name',
  'customer_phone',
  'delivery_address',
  'distance_km',
  'rider_earning',
  'lat',
  'lng',
  'manual_dispatch',
  'batch_id',
  'batch_index',
  'rider_accepted_at',
  'rider_id',
  'delivery_code_required',
  'payment_method',
  'created_at',
  'pickup_otp_verified_at',
  'rider_started_at',
  'pickup_issue_at',
  'customer_arrival_at',
  'customer_arrival_lat',
  'customer_arrival_lng',
  'customer_call_attempt_count',
  'customer_call_last_attempt_at',
  'customer_unavailable_case',
  'unreachable_report',
  'leave_at_door_enabled',
] as const;

/**
 * #214 privacy: the customer phone is exposed only to the assigned rider while
 * the delivery is active (out_for_delivery + pickup verified). Pre-pickup
 * cards and all other statuses omit the number.
 */
export function sanitizeRiderActiveOrder(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const canSeePhone =
    row.order_status === 'out_for_delivery' && row.pickup_otp_verified_at != null;
  for (const key of RIDER_ACTIVE_ORDER_KEYS) {
    if (key === 'customer_phone' && !canSeePhone) continue;
    if (key in row && row[key] !== undefined) {
      out[key] = row[key];
    }
  }
  return out;
}

export async function fetchActiveOrders(
  riderId: string,
  tenantId: string,
): Promise<Record<string, unknown>[]> {
  return fetchActiveOrdersEnriched(riderId, tenantId);
}

async function fetchActiveOrdersEnriched(
  riderId: string,
  tenantId: string,
): Promise<Record<string, unknown>[]> {
  const { data, error } = await supabaseAdmin
    .from('orders')
    .select(RIDER_ACTIVE_ORDER_COLUMNS)
    .eq('rider_id', riderId)
    .eq('restaurant_id', tenantId)
    .not('order_status', 'in', '("delivered","cancelled")')
    .order('rider_accepted_at', { ascending: true })
    .limit(2);

  if (error) {
    logger.error('Failed to fetch rider active orders:', error);
    throw new Error(`rider active orders read failed: ${error.message}`);
  }

  const rows = ((data || []) as unknown as Record<string, unknown>[]).map(
    sanitizeRiderActiveOrder,
  );

  // S3 + #148: one round trip carries the open report state, the tenant
  // leave-at-door flag, and the tenant's rider_base_rate_per_km.
  let leaveAtDoorEnabled = false;
  let payoutConfig: RiderPayoutConfig = { ...DEFAULT_RIDER_PAYOUT };
  let reportsByOrder = new Map<string, Record<string, unknown>>();
  const attemptsByOrder = new Map<string, { count: number; lastAt: string | null }>();
  let casesByOrder = new Map<string, CustomerUnavailableCaseSummary | null>();
  const orderIds = rows.map((r) => r.id as string);
  try {
    const [settingsRes, reportsRes, attemptsRes, caseResults] = await Promise.all([
      tenantDb(tenantId)
        .select(
          'restaurant_settings_v2',
          'leave_at_door_enabled, rider_base_rate_per_km, return_pay_enabled, return_pay_per_km, peak_pay_enabled, peak_pay_start, peak_pay_end, peak_pay_amount',
        )
        .maybeSingle(),
      rows.length > 0
        ? tenantDb(tenantId)
            .select(
              'order_unreachable_reports',
              'id, order_id, report_kind, status, first_call_at, reported_at, retry_call_at, cancel_due_at, leave_at_door_authorized_at, wait_started_at, wait_expires_at',
            )
            .in('order_id', orderIds)
            .eq('status', 'open')
        : Promise.resolve({ data: [] as Record<string, unknown>[] }),
      rows.length > 0
        ? tenantDb(tenantId)
            .select(
              'order_unreachable_call_attempts',
              'order_id, rider_id, sequence, attempted_at',
            )
            .in('order_id', orderIds)
            .eq('rider_id', riderId)
        : Promise.resolve({ data: [] as Record<string, unknown>[] }),
      Promise.all(
        orderIds.map(async (orderId) => {
          try {
            const { data: caseData } = await tenantDb(tenantId).rpc(
              'get_customer_unavailable_case',
              { p_order_id: orderId },
            );
            const caseRow = (Array.isArray(caseData) ? caseData[0] : caseData) as
              | CustomerUnavailableCaseRow
              | null
              | undefined;
            return [orderId, toCustomerUnavailableCaseSummary(caseRow)] as const;
          } catch (caseErr) {
            logger.warn('[RiderActions] customer-unavailable case read failed:', caseErr);
            return [orderId, null] as const;
          }
        }),
      ),
    ]);
    const settingsRow = settingsRes.data as {
      leave_at_door_enabled?: boolean | null;
      rider_base_rate_per_km?: number | string | null;
    } | null;
    leaveAtDoorEnabled = Boolean(settingsRow?.leave_at_door_enabled);
    payoutConfig = payoutConfigFromRow(settingsRow as Record<string, unknown> | null);
    reportsByOrder = new Map(
      ((reportsRes.data ?? []) as unknown as Record<string, unknown>[]).map((row) => [
        String(row.order_id),
        row,
      ]),
    );
    for (const attempt of (attemptsRes.data ?? []) as unknown as Array<{
      order_id?: string | null;
      attempted_at?: string | null;
    }>) {
      const key = String(attempt.order_id);
      const prev = attemptsByOrder.get(key) ?? { count: 0, lastAt: null };
      const at = attempt.attempted_at ?? null;
      attemptsByOrder.set(key, {
        count: prev.count + 1,
        lastAt: at && (!prev.lastAt || Date.parse(at) > Date.parse(prev.lastAt)) ? at : prev.lastAt,
      });
    }
    casesByOrder = new Map(caseResults);
  } catch (err) {
    logger.warn('[RiderActions] unreachable report enrichment failed:', err);
  }

  return rows.map((row) => {
    const orderId = String(row.id);
    const attemptInfo = attemptsByOrder.get(orderId);
    return {
      ...row,
      rider_earning:
        row.rider_earning != null
          ? row.rider_earning
          : resolveOrderDisplayEarning(
              {
                rider_earning: null,
                distance_km: typeof row.distance_km === 'number' ? row.distance_km : null,
                created_at: typeof row.created_at === 'string' ? row.created_at : null,
              },
              payoutConfig,
            ),
      leave_at_door_enabled: leaveAtDoorEnabled,
      unreachable_report: reportsByOrder.get(orderId) ?? null,
      customer_call_attempt_count: attemptInfo?.count ?? 0,
      customer_call_last_attempt_at: attemptInfo?.lastAt ?? null,
      customer_unavailable_case: casesByOrder.get(orderId) ?? null,
    };
  });
}

interface RiderReturnRow {
  id: string;
  order_id: string;
  status: string;
  penalty_amount: number | null;
  penalty_reason: string | null;
  confirmed_at: string | null;
  orders: { friendly_id: string | null } | { friendly_id: string | null }[] | null;
}

export interface ReturnsReadResult {
  rows: RiderReturnRow[];
  error: { message: string } | null;
}

/** Monday 00:00 IST of the current week, as an ISO instant. */
export function currentWeekStartIso(): string {
  const { weekStart } = getCurrentWeekRange();
  return new Date(`${weekStart}T00:00:00+05:30`).toISOString();
}

export async function fetchRiderWeekReturns(
  riderId: string,
  weekStartIso: string,
): Promise<ReturnsReadResult> {
  // Dashboard penalty notice. A rider's active membership is the tenant
  // boundary, so a penalty from a previous restaurant never appears here.
  const tenantId = await riderActiveTenantId(riderId);
  if (!tenantId) return { rows: [], error: null };
  const { data, error } = await tenantDb(tenantId)
    .select('order_returns', 'id, order_id, status, penalty_amount, penalty_reason, confirmed_at, orders(friendly_id)')
    .eq('rider_id', riderId)
    .in('status', ['returned', 'force_closed'])
    .gte('confirmed_at', weekStartIso)
    .order('confirmed_at', { ascending: false });
  if (error) return { rows: [], error };
  return { rows: (data ?? []) as unknown as RiderReturnRow[], error: null };
}

export interface RiderDashboardData {
  success: boolean;
  stats?: RiderStats;
  activeOrders?: Record<string, unknown>[];
  pendingReturns?: RiderPendingReturn[];
  penaltyNotice?: { count: number; total: number } | null;
  /** DB-clock timestamp for rider-side wait countdowns (only when relevant). */
  serverNow?: string | null;
  authExpired?: boolean;
  error?: string;
}

/**
 * Post-auth dashboard read shared by `getRiderDashboardData` (Server Action)
 * and `GET /api/rider/dashboard`. Every section read is time-bounded and
 * settled independently so one slow query omits only its field instead of
 * blanking live order cards.
 */
export async function readRiderDashboardData(riderId: string): Promise<RiderDashboardData> {
  // S2-11: dashboard stats/orders are scoped to the rider's active tenant so a
  // switch can never count the previous restaurant's deliveries.
  const tenantId = await riderActiveTenantId(riderId);
  if (!tenantId) {
    return {
      success: true,
      authExpired: false,
      stats: {
        totalDeliveries: 0, totalEarnings: 0, todayDeliveries: 0, todayEarnings: 0,
        todayDistanceKm: 0, weekDeliveries: 0, weekEarnings: 0,
      },
      activeOrders: [],
      pendingReturns: [],
      penaltyNotice: null,
    };
  }

  const [statsResult, activeOrdersResult, pendingReturnsResult, weekReturnsResult] =
    await Promise.allSettled([
      withTimeout(computeRiderStats(riderId, tenantId), RIDER_DB_TIMEOUT_MS, 'rider stats'),
      withTimeout(fetchActiveOrdersEnriched(riderId, tenantId), RIDER_DB_TIMEOUT_MS, 'rider active orders'),
      withTimeout(fetchPendingReturns(riderId), RIDER_DB_TIMEOUT_MS, 'rider pending returns'),
      withTimeout(
        fetchRiderWeekReturns(riderId, currentWeekStartIso()),
        RIDER_DB_TIMEOUT_MS,
        'rider week returns',
      ),
    ]);

  if (weekReturnsResult.status === 'rejected') {
    logger.error('[RiderActions] dashboard week returns timed out', weekReturnsResult.reason);
  } else if (weekReturnsResult.value.error) {
    logger.error('[RiderActions] dashboard week returns query failed', weekReturnsResult.value.error);
  }

  const weekReturnsOk =
    weekReturnsResult.status === 'fulfilled' && !weekReturnsResult.value.error;
  const returnRows = weekReturnsOk ? weekReturnsResult.value.rows : [];
  const penalized = returnRows.filter((r) => Number(r.penalty_amount ?? 0) > 0);
  const activeOrders =
    activeOrdersResult.status === 'fulfilled' ? activeOrdersResult.value : undefined;
  const hasActiveWait = (activeOrders ?? []).some((o) => {
    const c = o.customer_unavailable_case as { status?: string } | null | undefined;
    return c?.status === 'active';
  });
  let serverNow: string | null = null;
  if (hasActiveWait) {
    try {
      const { data: dbNow } = await supabaseAdmin.rpc('db_now');
      if (typeof dbNow === 'string') serverNow = dbNow;
    } catch (err) {
      logger.warn('[RiderActions] db_now read failed for wait countdown:', err);
    }
  }

  return {
    success: true,
    authExpired: false,
    stats: statsResult.status === 'fulfilled' ? statsResult.value : undefined,
    activeOrders,
    pendingReturns:
      pendingReturnsResult.status === 'fulfilled' ? pendingReturnsResult.value : undefined,
    serverNow,
    penaltyNotice: weekReturnsOk
      ? penalized.length > 0
        ? {
            count: penalized.length,
            total: penalized.reduce((sum, r) => sum + Number(r.penalty_amount ?? 0), 0),
          }
        : null
      : undefined,
  };
}
