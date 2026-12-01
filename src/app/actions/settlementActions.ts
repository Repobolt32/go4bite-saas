'use server';

import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { verifyAdminSession, verifyRiderSession, verifyRiderToken } from '@/lib/auth';
import { isValidUUID } from '@/lib/validation';
import {
  computeSettlementBreakdown,
  DEFAULT_RIDER_PAYOUT,
  hasSettlementActivity,
  type RiderPayoutConfig,
  type SettlementReturnRow,
} from '@/lib/riderPayout';
import { getRiderPayoutConfig } from '@/lib/riderPayoutConfig';
import { isMondayDate } from '@/lib/weekRange';
import { logger } from '@/lib/logger';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

interface SettlePayload {
  riderId: string;
  weekStart: string;
  weekEnd: string;
  notes?: string;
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

  const flightKey = `${riderId}:${weekStart}`;
  const existingFlight = inFlightSettlements.get(flightKey);
  if (existingFlight) {
    return existingFlight;
  }

  const execPromise = (async () => {
    try {
      return await executeSettlement(payload);
    } finally {
      inFlightSettlements.delete(flightKey);
    }
  })();

  inFlightSettlements.set(flightKey, execPromise);
  return execPromise;
}

export type { SettlementBreakdown, SettlementReturnRow } from '@/lib/riderPayout';

export async function computeSettlementEarnings(
  delivered: Array<{ rider_earning?: number | null; distance_km?: number | null }>,
  cancelledAfterPickup: Array<{ rider_earning?: number | null }> = [],
  returns: SettlementReturnRow[] = [],
  payoutConfig: RiderPayoutConfig = DEFAULT_RIDER_PAYOUT,
): Promise<number> {
  return computeSettlementBreakdown(delivered, cancelledAfterPickup, returns, payoutConfig).netTotal;
}

async function executeSettlement(payload: SettlePayload) {
  const { riderId, weekStart, weekEnd, notes } = payload;
  const weekStartIso = new Date(`${weekStart}T00:00:00+05:30`).toISOString();
  const weekEndIso = new Date(`${weekEnd}T23:59:59+05:30`).toISOString();

  // F5: reject overlapping windows. Same-key (week_start === payload.weekStart)
  // rows are allowed through — the RPC's advisory lock + delta converge them.
  const { data: overlapping, error: overlapError } = await supabaseAdmin
    .from('rider_settlements')
    .select('id')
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

  const { data: orders, error: ordersError } = await supabaseAdmin
    .from('orders')
    .select('id, rider_id, rider_earning, distance_km, delivered_at, batch_id')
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

  const deliveredRows = orders ?? [];

  // Ensure the rider has no active orders in flight
  const { data: activeOrders, error: activeOrdersError } = await supabaseAdmin
    .from('orders')
    .select('id')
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

  // Part C: a cancelled-after-assignment order and any completed return legs
  // also pay the rider for this week.
  const { data: cancelledRows, error: cancelledError } = await supabaseAdmin
    .from('orders')
    .select('id, rider_earning')
    .is('deleted_at', null)
    .eq('order_status', 'cancelled')
    .eq('rider_id', riderId)
    .not('cancellation_stage', 'is', null)
    .gte('updated_at', weekStartIso)
    .lte('updated_at', weekEndIso);

  const { data: returnRows, error: returnsError } = await supabaseAdmin
    .from('order_returns')
    .select('id, status, return_leg_earning, penalty_amount')
    .eq('rider_id', riderId)
    .in('status', ['returned', 'force_closed'])
    .gte('confirmed_at', weekStartIso)
    .lte('confirmed_at', weekEndIso);

  if (cancelledError) {
    logger.error('[SettlementActions] cancelled earnings read failed', cancelledError);
    return { success: false, error: 'Failed to validate settlement inputs' };
  }
  if (returnsError) {
    logger.error('[SettlementActions] return earnings read failed', returnsError);
    return { success: false, error: 'Failed to validate settlement inputs' };
  }

  const cancelled = cancelledRows ?? [];
  const returns = returnRows ?? [];

  if (!hasSettlementActivity(deliveredRows, cancelled, returns)) {
    return {
      success: false,
      error: 'No payable activity found for this rider in the specified week',
    };
  }

  const payoutConfig = await getRiderPayoutConfig();
  const totalEarnings = await computeSettlementEarnings(
    deliveredRows,
    cancelled,
    returns,
    payoutConfig,
  );
  const totalBonus = 0;
  const totalDeliveries = deliveredRows.length;

  const calculatedTotalAmount = totalEarnings;

  // Fetch existing notes only — the ledger delta is computed atomically
  // inside settle_rider_week, so this read cannot race the balance.
  const { data: existingSettlement, error: notesError } = await supabaseAdmin
    .from('rider_settlements')
    .select('notes')
    .eq('rider_id', riderId)
    .eq('week_start', weekStart)
    .maybeSingle();

  if (notesError) {
    logger.error('[SettlementActions] existing settlement notes read failed', notesError);
    return { success: false, error: 'Failed to validate settlement inputs' };
  }

  // HUNT-008: one atomic authority — the settlement-row upsert AND the ledger
  // delta happen in a single settle_rider_week RPC call (advisory xact lock on
  // rider+week, previous total read FOR UPDATE, delta applied in the same
  // transaction). No second roundtrip, so concurrent settles cannot
  // double-credit riders.total_settled.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error: rpcError } = await supabaseAdmin.rpc('settle_rider_week' as any, {
    p_rider_id: riderId,
    p_week_start: weekStart,
    p_week_end: weekEnd,
    p_total_deliveries: totalDeliveries,
    p_total_earnings: totalEarnings,
    p_total_bonus: totalBonus,
    p_total_amount: calculatedTotalAmount,
    p_notes: notes || existingSettlement?.notes || null,
  });

  if (rpcError) {
    // BUG-044: never fall back to a read-modify-write of riders.total_settled
    // — concurrent settlements would lose or double-count the delta. Surface
    // the failure so the admin can retry.
    logger.error('[SettlementActions] settle_rider_week failed — settlement balance not updated', rpcError);
    return { success: false, error: 'Failed to update rider settlement balance' };
  }

  const { data, error } = await supabaseAdmin
    .from('rider_settlements')
    .select()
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

  let query = supabaseAdmin
    .from('rider_settlements')
    .select('*, riders(name, phone)')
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

  const { data, error } = await supabaseAdmin
    .from('rider_settlements')
    .select('rider_id, week_start')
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

  const { data, error } = await supabaseAdmin
    .from('rider_settlements')
    .select('id, settled_at, total_amount, notes')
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
  const { data, error } = await supabaseAdmin
    .from('rider_settlements')
    .select('week_start, week_end, total_amount, total_deliveries, settled_at, notes')
    .eq('rider_id', riderId)
    .order('week_start', { ascending: false })
    .limit(safeLimit);

  if (error) return { success: false, error: error.message };
  return { success: true, data: (data ?? []) as RiderSettlementHistoryRow[] };
}
