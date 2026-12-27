import { tenantDb } from '@/lib/tenantDb';
import {
  calculateTripPayout,
  computeSettlementBreakdown,
  type RiderPayoutConfig,
} from '@/lib/riderPayout';
import { getRiderPayoutConfig } from '@/lib/riderPayoutConfig';
import { logger } from '@/lib/logger';
import { getCurrentMonthRange, getCurrentWeekRange } from '@/lib/weekRange';

export interface EarningsBucket {
  deliveredEarnings: number;
  cancelledEarnings: number;
  otherEarnings: number;
  penaltyTotal: number;
  netTotal: number;
  deliveries: number;
}

export interface EarningsDay extends EarningsBucket {
  date: string;
}

export interface EarningsWeek extends EarningsBucket {
  startDate: string;
  endDate: string;
  label: string;
}

export interface PenaltyItem {
  id: string;
  orderId: string;
  reference: string | null;
  at: string;
  amount: number;
  reason: string | null;
}

export interface ActivityOrder {
  orderId: string;
  reference: string | null;
  at: string;
  amount: number;
}

export interface RiderEarningsSettlement {
  settledAmount: number;
  settledAt: string | null;
  notes: string | null;
}

export interface RiderEarningsSummary {
  weekDays: EarningsDay[];
  monthWeeks: EarningsWeek[];
  penalties: PenaltyItem[];
  recentOrders: ActivityOrder[];
  settlement: RiderEarningsSettlement | null;
}

export type RiderEarningsResponse =
  | { success: true; data: RiderEarningsSummary }
  | { success: false; error: string };

interface RiderDeliveredRow {
  id: string;
  friendly_id: string | null;
  rider_earning: number | null;
  rider_base_pay?: number | null;
  rider_return_pay?: number | null;
  rider_peak_pay?: number | null;
  distance_km: number | null;
  delivered_at: string | null;
  created_at?: string | null;
}

interface RiderCancelledRow {
  id: string;
  rider_earning: number | null;
  updated_at: string;
  cancellation_stage: number | null;
  utf_at: string | null;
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

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function istDateKey(iso: string): string {
  return new Date(new Date(iso).getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

function eachDate(startDate: string, endDate: string): string[] {
  const dates: string[] = [];
  const cursor = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  while (cursor <= end) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

function emptyEarningsBucket(): EarningsBucket {
  return {
    deliveredEarnings: 0,
    cancelledEarnings: 0,
    otherEarnings: 0,
    penaltyTotal: 0,
    netTotal: 0,
    deliveries: 0,
  };
}

function addBuckets(target: EarningsBucket, source: EarningsBucket): void {
  target.deliveredEarnings += source.deliveredEarnings;
  target.cancelledEarnings += source.cancelledEarnings;
  target.otherEarnings += source.otherEarnings;
  target.penaltyTotal += source.penaltyTotal;
  target.netTotal += source.netTotal;
  target.deliveries += source.deliveries;
}

interface EarningsDayRows {
  delivered: RiderDeliveredRow[];
  cancelled: RiderCancelledRow[];
  returns: RiderReturnRow[];
}

function bucketForDay(rows: EarningsDayRows, payoutConfig: RiderPayoutConfig): EarningsBucket {
  const breakdown = computeSettlementBreakdown(
    rows.delivered,
    rows.cancelled,
    rows.returns,
    payoutConfig,
  );
  return {
    deliveredEarnings: breakdown.deliveredEarnings,
    cancelledEarnings: breakdown.cancelledLegEarnings,
    // Return legs are never paid (ADR-0003/0005); penalties are the only
    // return-related line and they are deducted below.
    otherEarnings: 0,
    penaltyTotal: breakdown.penaltyTotal,
    netTotal: breakdown.netTotal,
    deliveries: rows.delivered.length,
  };
}

interface ReturnsReadResult {
  rows: RiderReturnRow[];
  error: { message: string } | null;
}

async function fetchRiderReturns(
  riderId: string,
  windowStartIso: string,
  tenantId: string,
): Promise<ReturnsReadResult> {
  const { data, error } = await tenantDb(tenantId)
    .select('order_returns', 'id, order_id, status, penalty_amount, penalty_reason, confirmed_at, orders(friendly_id)')
    .eq('rider_id', riderId)
    .in('status', ['returned', 'force_closed'])
    .gte('confirmed_at', windowStartIso)
    .order('confirmed_at', { ascending: false });

  if (error) return { rows: [], error };
  return { rows: (data ?? []) as unknown as RiderReturnRow[], error: null };
}

function joinedFriendlyId(joined: RiderReturnRow['orders']): string | null {
  if (Array.isArray(joined)) return joined[0]?.friendly_id ?? null;
  return joined?.friendly_id ?? null;
}

/**
 * Post-auth rider earnings history read shared between
 * `getRiderEarningHistory` (Server Action) and `GET /api/rider/earnings`
 * (abortable HTTP route). Always tenant-scoped: `tenantId === null` returns an
 * empty history rather than cross-tenant money data.
 */
export async function readRiderEarningsHistory(
  riderId: string,
  tenantId: string | null,
): Promise<RiderEarningsResponse> {
  const { weekStart, weekEnd } = getCurrentWeekRange();
  const { monthStart, monthEnd } = getCurrentMonthRange();
  const windowStartDate = weekStart < monthStart ? weekStart : monthStart;
  const windowStartIso = new Date(`${windowStartDate}T00:00:00+05:30`).toISOString();
  const nowIso = new Date().toISOString();

  const db = tenantId ? tenantDb(tenantId) : null;
  let deliveredRes: { data: unknown; error: unknown };
  let returnsRes: ReturnsReadResult;
  let cancelledRes: { data: unknown; error: unknown };
  let settlementRes: { data: unknown; error: unknown };

  if (db && tenantId) {
    [deliveredRes, returnsRes, cancelledRes, settlementRes] = await Promise.all([
      db
        .select(
          'orders',
          'id, friendly_id, rider_earning, rider_base_pay, rider_return_pay, rider_peak_pay, distance_km, delivered_at, created_at',
        )
        .is('deleted_at', null)
        .eq('rider_id', riderId)
        .eq('order_status', 'delivered')
        .gte('delivered_at', windowStartIso)
        .order('delivered_at', { ascending: false }),
      fetchRiderReturns(riderId, windowStartIso, tenantId),
      db
        .select('orders', 'id, rider_earning, updated_at, cancellation_stage, utf_at')
        .is('deleted_at', null)
        .eq('rider_id', riderId)
        .eq('order_status', 'cancelled')
        .not('cancellation_stage', 'is', null)
        .gte('updated_at', windowStartIso)
        .lte('updated_at', nowIso),
      db
        .select('rider_settlements', 'total_amount, settled_at, notes')
        .eq('rider_id', riderId)
        .eq('week_start', weekStart)
        .maybeSingle(),
    ]);
  } else {
    // No tenant can own this rider's money (apex with no deployment bridge and
    // no membership): show an empty history rather than cross-tenant data.
    deliveredRes = { data: [], error: null };
    returnsRes = { rows: [], error: null };
    cancelledRes = { data: [], error: null };
    settlementRes = { data: null, error: null };
  }

  if (deliveredRes.error) {
    logger.error('getRiderEarningHistory: delivered read failed', deliveredRes.error);
    return { success: false, error: 'Could not load earnings' };
  }
  if (returnsRes.error) {
    logger.error('getRiderEarningHistory: returns read failed', returnsRes.error);
    return { success: false, error: 'Could not load earnings' };
  }
  if (cancelledRes.error) {
    logger.error('getRiderEarningHistory: cancelled read failed', cancelledRes.error);
    return { success: false, error: 'Could not load earnings' };
  }
  if (settlementRes.error) {
    logger.error('getRiderEarningHistory: settlement read failed', settlementRes.error);
    return { success: false, error: 'Could not load earnings' };
  }

  const delivered = (deliveredRes.data ?? []) as unknown as RiderDeliveredRow[];
  const cancelled = (cancelledRes.data ?? []) as unknown as RiderCancelledRow[];
  const returns = returnsRes.rows;
  const settlementRow = settlementRes.data as {
    total_amount: number | null;
    settled_at: string | null;
    notes: string | null;
  } | null;

  const payoutConfig = await getRiderPayoutConfig(tenantId);

  const deliveredByDate = new Map<string, RiderDeliveredRow[]>();
  for (const row of delivered) {
    if (!row.delivered_at) continue;
    const key = istDateKey(row.delivered_at);
    const list = deliveredByDate.get(key);
    if (list) list.push(row);
    else deliveredByDate.set(key, [row]);
  }

  const cancelledByDate = new Map<string, RiderCancelledRow[]>();
  for (const row of cancelled) {
    const key = istDateKey(row.updated_at);
    const list = cancelledByDate.get(key);
    if (list) list.push(row);
    else cancelledByDate.set(key, [row]);
  }

  const returnsByDate = new Map<string, RiderReturnRow[]>();
  for (const row of returns) {
    if (!row.confirmed_at) continue;
    const key = istDateKey(row.confirmed_at);
    const list = returnsByDate.get(key);
    if (list) list.push(row);
    else returnsByDate.set(key, [row]);
  }

  const dayBuckets = new Map<string, EarningsBucket>();
  for (const date of eachDate(windowStartDate, monthEnd)) {
    dayBuckets.set(
      date,
      bucketForDay(
        {
          delivered: deliveredByDate.get(date) ?? [],
          cancelled: cancelledByDate.get(date) ?? [],
          returns: returnsByDate.get(date) ?? [],
        },
        payoutConfig,
      ),
    );
  }

  const weekDays: EarningsDay[] = eachDate(weekStart, weekEnd).map((date) => ({
    date,
    ...(dayBuckets.get(date) ?? emptyEarningsBucket()),
  }));

  const monthWeekMap = new Map<string, EarningsWeek>();
  for (const date of eachDate(monthStart, monthEnd)) {
    const day = new Date(`${date}T00:00:00Z`);
    const dayOfWeek = day.getUTCDay();
    const mondayOffset = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
    const monday = new Date(day);
    monday.setUTCDate(day.getUTCDate() - mondayOffset);
    const weekKey = monday.toISOString().slice(0, 10);
    const bucket = dayBuckets.get(date) ?? emptyEarningsBucket();
    const existing = monthWeekMap.get(weekKey);

    if (existing) {
      existing.endDate = date;
      addBuckets(existing, bucket);
    } else {
      monthWeekMap.set(weekKey, {
        startDate: date,
        endDate: date,
        label: '',
        ...bucket,
      });
    }
  }

  const monthWeeks: EarningsWeek[] = Array.from(monthWeekMap.values())
    .sort((a, b) => a.startDate.localeCompare(b.startDate))
    .map((week, index) => ({ ...week, label: `W${index + 1}` }));

  const penalties: PenaltyItem[] = returns
    .filter((row) => row.confirmed_at != null && Number(row.penalty_amount ?? 0) > 0)
    .sort((a, b) => (b.confirmed_at ?? '').localeCompare(a.confirmed_at ?? ''))
    .slice(0, 50)
    .map((row) => ({
      id: row.id,
      orderId: row.order_id,
      reference: joinedFriendlyId(row.orders),
      at: row.confirmed_at as string,
      amount: Number(row.penalty_amount ?? 0),
      reason: row.penalty_reason,
    }));

  const recentOrders: ActivityOrder[] = delivered
    .filter((row) => row.delivered_at != null)
    .sort((a, b) => (b.delivered_at ?? '').localeCompare(a.delivered_at ?? ''))
    .slice(0, 20)
    .map((row) => ({
      orderId: row.id,
      reference: row.friendly_id,
      at: row.delivered_at as string,
      amount:
        row.rider_earning ??
        (row.distance_km != null
          ? calculateTripPayout(row.distance_km, payoutConfig, {
              placedAt: row.created_at ?? undefined,
            }).total
          : 0),
    }));

  const settlement: RiderEarningsSettlement | null = settlementRow
    ? {
        settledAmount: Number(settlementRow.total_amount ?? 0),
        settledAt: settlementRow.settled_at,
        notes: settlementRow.notes,
      }
    : null;

  return {
    success: true,
    data: { weekDays, monthWeeks, penalties, recentOrders, settlement },
  };
}
