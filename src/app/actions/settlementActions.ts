'use server';

import { verifyAdminSession, verifyRiderSession, verifyRiderToken, requireRiderMembership, requireRiderMembershipFromCookie } from '@/lib/auth';
import { isValidUUID } from '@/lib/validation';
import {
  computeSettlementBreakdown,
  DEFAULT_RIDER_PAYOUT,
  hasSettlementActivity,
  isSettlementPayableCancellation,
  type RiderPayoutConfig,
  type SettlementCancelledRow,
  type SettlementReturnRow,
} from '@/lib/riderPayout';
import { getRiderPayoutConfig } from '@/lib/riderPayoutConfig';
import { isMondayDate } from '@/lib/weekRange';
import { logger } from '@/lib/logger';
import { tenantDb } from '@/lib/tenantDb';
import { resolveOrderTenant } from '@/lib/requestTenant';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

interface SettlePayload {
  riderId: string;
  weekStart: string;
  weekEnd: string;
  notes?: string;
}

interface TenantResult {
  ok: true;
  tenantId: string;
}

/**
 * Settlement is tenant money. The tenant comes from the request path (or the
 * deployment bridge at apex), fails closed on an unresolvable slug, and is
 * never accepted from the client payload.
 */
async function resolveSettlementTenant(): Promise<TenantResult | { ok: false; error: string }> {
  try {
    const ctx = await resolveOrderTenant();
    if (!ctx) return { ok: false, error: 'Unknown restaurant' };
    return { ok: true, tenantId: ctx.tenantId };
  } catch (err) {
    logger.error('[SettlementActions] tenant resolution failed', err);
    return { ok: false, error: 'Unknown restaurant' };
  }
}

const inFlightSettlements = new Map<string, Promise<{ success: boolean; data?: unknown; error?: string }>>();

export async function settleWeeklyPayout(payload: SettlePayload) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  const { riderId, weekStart, weekEnd } = payload;

  if (!riderId || typeof riderId !== 'string' || riderId.length === 0) {
    return { success: false, error: 'Invalid rider ID' };
  }
  if (!weekStart || !weekEnd) {
    return { success: false, error: 'Week start and end dates are required' };
  }

  if (!isMondayDate(weekStart) || !DATE_RE.test(weekEnd)) {
    return { success: false, error: 'weekStart must be a Monday (YYYY-MM-DD) and weekEnd a valid date' };
  }

  const tenantRes = await resolveSettlementTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };
  const tenantId = tenantRes.tenantId;

  // The in-process lock is tenant-keyed: the same rider can settle the same
  // week at two different restaurants.
  const flightKey = `${tenantId}:${riderId}:${weekStart}`;
  const existingFlight = inFlightSettlements.get(flightKey);
  if (existingFlight) {
    return existingFlight;
  }

  const execPromise = (async () => {
    try {
      return await executeSettlement(payload, tenantId);
    } finally {
      inFlightSettlements.delete(flightKey);
    }
  })();

  inFlightSettlements.set(flightKey, execPromise);
  return execPromise;
}

export type { SettlementBreakdown, SettlementCancelledRow, SettlementReturnRow } from '@/lib/riderPayout';

export async function computeSettlementEarnings(
  delivered: Array<{ rider_earning?: number | null; distance_km?: number | null }>,
  cancelledAfterPickup: SettlementCancelledRow[] = [],
  returns: SettlementReturnRow[] = [],
  payoutConfig: RiderPayoutConfig = DEFAULT_RIDER_PAYOUT,
): Promise<number> {
  return computeSettlementBreakdown(delivered, cancelledAfterPickup, returns, payoutConfig).netTotal;
}

async function executeSettlement(payload: SettlePayload, tenantId: string) {
  const { riderId, weekStart, weekEnd, notes } = payload;
  const weekStartIso = new Date(`${weekStart}T00:00:00+05:30`).toISOString();
  const weekEndIso = new Date(`${weekEnd}T23:59:59+05:30`).toISOString();
  const db = tenantDb(tenantId);

  // F5: reject overlapping windows. Same-key (week_start === payload.weekStart)
  // rows are allowed through — the RPC's advisory lock + delta converge them.
  // Every read below is tenant-scoped by tenantDb.
  const { data: overlapping, error: overlapError } = await db
    .select('rider_settlements', 'id')
    .eq('rider_id', riderId)
    .neq('week_start', weekStart)
    .lt('week_start', weekEnd)
    .gt('week_end', weekStart)
    .limit(1);

  if (overlapError) {
    logger.error('[SettlementActions] overlap check failed', overlapError);
    return { success: false, error: 'Failed to validate settlement window' };
  }
  if (overlapping && overlapping.length > 0) {
    return { success: false, error: 'Week overlaps an existing settlement for this rider' };
  }

  const { data: orders, error: ordersError } = await db
    .select(
      'orders',
      'id, rider_id, rider_earning, rider_base_pay, rider_return_pay, rider_peak_pay, distance_km, delivered_at, batch_id',
    )
    .is('deleted_at', null)
    .eq('order_status', 'delivered')
    .eq('rider_id', riderId)
    .gte('delivered_at', weekStartIso)
    .lte('delivered_at', weekEndIso)
    .order('delivered_at', { ascending: true });

  if (ordersError) {
    logger.error('[SettlementActions] delivered orders read failed', ordersError);
    return { success: false, error: 'Failed to validate settlement inputs' };
  }

  const deliveredRows = (orders ?? []) as unknown as SettlementOrder[];

  // Ensure the rider has no active orders in flight at this tenant.
  const { data: activeOrders, error: activeOrdersError } = await db
    .select('orders', 'id')
    .eq('rider_id', riderId)
    .not('order_status', 'in', '("delivered","cancelled")');

  if (activeOrdersError) {
    logger.error('[SettlementActions] active order check failed', activeOrdersError);
    return { success: false, error: 'Failed to validate settlement inputs' };
  }

  if (activeOrders && activeOrders.length > 0) {
    return { success: false, error: 'Cannot settle: Rider has active orders in flight.' };
  }

  // Settlement must never silently count a missing rider_earning as ₹0 —
  // that underpays the rider and destroys the evidence. Recompute from
  // distance_km when possible; otherwise refuse the whole settlement with
  // the offending order ids listed.
  interface SettlementOrder {
    id?: string;
    rider_earning?: number | null;
    rider_base_pay?: number | null;
    rider_return_pay?: number | null;
    rider_peak_pay?: number | null;
    distance_km?: number | null;
    delivered_at?: string | null;
    batch_id?: string | null;
  }
  const unreconcilable = (deliveredRows as SettlementOrder[]).filter(
    (o) => (o.rider_earning == null) && (o.distance_km == null),
  );
  if (unreconcilable.length > 0) {
    const ids = unreconcilable.map((o) => o.id ?? '(no id)').join(', ');
    logger.error(
      '[SettlementActions] delivered orders with no rider_earning and no distance_km — refusing settlement',
      { ids },
    );
    return {
      success: false,
      error: `Settlement blocked: delivered order(s) [${ids}] have no rider_earning and no distance to recompute from. Fix these orders before settling — paying them silently as ₹0 would underpay the rider.`,
    };
  }

  // ADR-0003/0004: only a stage-3 customer cancel or an owner Unable-to-Fulfil
  // that was declared after a rider was assigned pays the delivery fee. A
  // customer stage-0/1/2 cancel pays nothing (its `rider_earning` is 0 or is
  // deliberately ignored), and a return leg is never paid.
  const { data: cancelledRows, error: cancelledError } = await db
    .select('orders', 'id, rider_earning, cancellation_stage, utf_at')
    .is('deleted_at', null)
    .eq('order_status', 'cancelled')
    .eq('rider_id', riderId)
    .not('cancellation_stage', 'is', null)
    .gte('updated_at', weekStartIso)
    .lte('updated_at', weekEndIso);

  // ADR 0002: penalties are not week-scoped. Every unapplied tenant penalty
  // is applied in this rider's next settlement, however old it is. The
  // authoritative selection/apply happens atomically inside settle_rider_week;
  // this read only decides whether a penalty-only week has payable activity.
  const { data: unappliedPenaltyRows, error: penaltiesError } = await db
    .select('order_returns', 'id, penalty_amount')
    .eq('rider_id', riderId)
    .gt('penalty_amount', 0)
    .is('penalty_applied_at', null)
    .is('penalty_applied_settlement_id', null);

  if (cancelledError) {
    logger.error('[SettlementActions] cancelled earnings read failed', cancelledError);
    return { success: false, error: 'Failed to validate settlement inputs' };
  }
  if (penaltiesError) {
    logger.error('[SettlementActions] unapplied penalty read failed', penaltiesError);
    return { success: false, error: 'Failed to validate settlement inputs' };
  }

  const cancelled = ((cancelledRows ?? []) as unknown as SettlementCancelledRow[]).filter(
    isSettlementPayableCancellation,
  );
  const unappliedPenalties = (unappliedPenaltyRows ?? []) as unknown as Array<{
    id?: string;
    penalty_amount?: number | null;
  }>;

  if (!hasSettlementActivity(deliveredRows, cancelled, [], unappliedPenalties)) {
    return {
      success: false,
      error: 'No payable activity found for this rider in the specified week',
    };
  }

  const payoutConfig = await getRiderPayoutConfig(tenantId);
  const breakdown = computeSettlementBreakdown(
    deliveredRows,
    cancelled,
    [],
    payoutConfig,
  );
  // Gross weekly earnings; penalties and carried debt are applied atomically
  // inside settle_rider_week so cash paid is floored at max(0, net), each
  // penalty is marked applied exactly once, and unabsorbed penalty becomes
  // tenant-scoped outstanding debt.
  const totalEarnings = breakdown.deliveredEarnings + breakdown.cancelledLegEarnings;
  const totalBonus = 0;
  const totalDeliveries = deliveredRows.length;

  // Fetch existing notes only — the ledger delta is computed atomically
  // inside settle_rider_week, so this read cannot race the balance.
  const { data: existingSettlement, error: notesError } = await db
    .select('rider_settlements', 'notes')
    .eq('rider_id', riderId)
    .eq('week_start', weekStart)
    .maybeSingle();

  if (notesError) {
    logger.error('[SettlementActions] existing settlement notes read failed', notesError);
    return { success: false, error: 'Failed to validate settlement inputs' };
  }
  const existingNotes = (existingSettlement as unknown as { notes: string | null } | null)?.notes;

  // HUNT-008/S2-09 + ADR 0002: one atomic authority — the settlement-row
  // upsert, penalty markers, tenant debt balance and ledger delta all move in
  // a single tenant-aware settle_rider_week RPC call (advisory lock on
  // tenant+rider, balance/settlement/penalty rows FOR UPDATE). tenantDb
  // injects p_restaurant_id. p_total_amount is retained for signature
  // compatibility and ignored: the RPC computes cash paid = max(0, net).
  const { error: rpcError } = await tenantDb(tenantId).rpc('settle_rider_week', {
    p_rider_id: riderId,
    p_week_start: weekStart,
    p_week_end: weekEnd,
    p_total_deliveries: totalDeliveries,
    p_total_earnings: totalEarnings,
    p_total_bonus: totalBonus,
    p_total_amount: 0,
    p_notes: notes || existingNotes || null,
    p_delivered_base_pay: breakdown.deliveredBasePay,
    p_delivered_return_pay: breakdown.deliveredReturnPay,
    p_delivered_peak_pay: breakdown.deliveredPeakPay,
  });

  if (rpcError) {
    // BUG-044: never fall back to a read-modify-write of riders.total_settled
    // — concurrent settlements would lose or double-count the delta. Surface
    // the failure so the admin can retry.
    logger.error('[SettlementActions] settle_rider_week failed — settlement balance not updated', rpcError);
    return { success: false, error: 'Failed to update rider settlement balance' };
  }

  const { data, error } = await db
    .select('rider_settlements')
    .eq('rider_id', riderId)
    .eq('week_start', weekStart)
    .single();

  if (error) {
    return { success: false, error: error.message };
  }

  return { success: true, data };
}

export async function getSettlementHistory(riderId?: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  const tenantRes = await resolveSettlementTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };

  let query = tenantDb(tenantRes.tenantId)
    .select('rider_settlements', '*, riders(name, phone)')
    .order('week_start', { ascending: false });

  if (riderId) {
    query = query.eq('rider_id', riderId);
  }

  const { data, error } = await query;
  if (error) return { success: false, error: error.message };
  return { success: true, data };
}

export async function getAdminSettlementStatus(riderIds: string[], weekStart: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  const tenantRes = await resolveSettlementTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };

  const { data, error } = await tenantDb(tenantRes.tenantId)
    .select('rider_settlements', 'rider_id, week_start')
    .in('rider_id', riderIds)
    .eq('week_start', weekStart);

  if (error) return { success: false, error: error.message };
  return { success: true, data };
}

export async function getRiderWeekSettlementStatus(riderId: string, weekStart: string) {
  const auth = await verifyRiderSession();
  if (!auth.success) return { success: false, error: auth.error };

  if (auth.session?.id !== riderId) {
    return { success: false, error: 'Forbidden' };
  }

  const tenantRes = await resolveSettlementTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };

  // S4-04: a tenant-bound rider token must match the settlement tenant and
  // carry a live membership epoch. An unbound (pre-cutover) token is refused
  // in production.
  if (!auth.session?.tenantId) {
    if (process.env.NODE_ENV === 'production') {
      return { success: false, error: 'Unauthorized' };
    }
  } else {
    const gate = await requireRiderMembershipFromCookie();
    if (!gate.success) return { success: false, error: gate.error ?? 'Unauthorized' };
    if (gate.tenantId !== tenantRes.tenantId) {
      return { success: false, error: 'Forbidden' };
    }
  }

  const { data, error } = await tenantDb(tenantRes.tenantId)
    .select('rider_settlements', 'id, settled_at, total_amount, notes')
    .eq('rider_id', riderId)
    .eq('week_start', weekStart)
    .maybeSingle();

  if (error) return { success: false, error: error.message };
  return { success: true, data };
}

export interface RiderSettlementHistoryRow {
  week_start: string;
  week_end: string;
  total_amount: number;
  total_deliveries: number;
  settled_at: string | null;
  notes: string | null;
}

export async function getRiderSettlementHistory(
  sessionToken: string,
  riderId: string,
  limit = 8,
): Promise<{ success: boolean; data?: RiderSettlementHistoryRow[]; error?: string }> {
  if (!sessionToken || !isValidUUID(riderId)) {
    return { success: false, error: 'Invalid rider session' };
  }

  const session = await verifyRiderToken(sessionToken);
  if (!session.success || session.session?.id !== riderId) {
    return { success: false, error: 'Unauthorized: rider session does not match' };
  }

  const safeLimit = Math.min(Math.max(Math.trunc(limit) || 8, 1), 50);
  const tenantRes = await resolveSettlementTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };

  // S4-04: settlement reads require a live membership whose epoch matches the
  // token, bound to the settlement tenant. An unbound token is refused in
  // production.
  if (!session.session.tenantId) {
    if (process.env.NODE_ENV === 'production') {
      return { success: false, error: 'Unauthorized' };
    }
  } else {
    const gate = await requireRiderMembership(sessionToken);
    if (!gate.success) return { success: false, error: gate.error ?? 'Unauthorized' };
    if (gate.tenantId !== tenantRes.tenantId) {
      return { success: false, error: 'Forbidden' };
    }
  }

  const { data, error } = await tenantDb(tenantRes.tenantId)
    .select(
      'rider_settlements',
      'week_start, week_end, total_amount, total_deliveries, settled_at, notes',
    )
    .eq('rider_id', riderId)
    .order('week_start', { ascending: false })
    .limit(safeLimit);

  if (error) return { success: false, error: error.message };
  return { success: true, data: (data ?? []) as unknown as RiderSettlementHistoryRow[] };
}
