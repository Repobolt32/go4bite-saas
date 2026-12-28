import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { resolveBatchGate, estimateOnlyMatrixFetch, type GatePair } from '@/lib/batchMatrix';
import { findLostBatchPairs, type BatchableOrder, type LatLng } from '@/lib/batch';
import { getRestoCoordinates } from '@/lib/validation';
import { logger } from '@/lib/logger';
import { RETURN_PENALTY_WINDOW_DAYS } from '@/lib/cancellation';
import { calculateTripPayout, resolveOrderBasePay } from '@/lib/riderPayout';
import { getRiderPayoutConfig } from '@/lib/riderPayoutConfig';
import { priceTrip } from '@/lib/batchPricing';

export interface BatchRecommendationResult {
  kind: 'combine';
  orderBId: string;
  riderId: string;
  riderName: string;
  orderAId: string;
  tripKm: number;
}

export interface LostBatchAlert {
  kind: 'merge';
  riderId: string;
  riderName: string;
  orderAId: string;
  orderBId: string;
  tripKm: number;
  soloA: number;
  soloB: number;
  tripEarning: number;
}

export interface ReturnPenaltyCandidate {
  orderId: string;
  status: 'returned' | 'force_closed';
  createdAt: string;
  maxPenalty: number;
}

export interface BatchOrderRow {
  id: string;
  order_status: string | null;
  rider_id: string | null;
  batch_id: string | null;
  lat: number | null;
  lng: number | null;
  distance_km: number | null;
  duration_seconds: number | null;
  prep_deadline: string | null;
  rider_accepted_at: string | null;
  food_ready_at: string | null;
  rider_earning: number | null;
  rider_base_pay?: number | null;
  rider_return_pay?: number | null;
  rider_peak_pay?: number | null;
  eta_minutes: number | null;
  restaurant_id?: string | null;
}

export const BATCH_ORDER_COLS =
  'id, order_status, rider_id, batch_id, lat, lng, distance_km, duration_seconds, prep_deadline, rider_accepted_at, food_ready_at, rider_earning, rider_base_pay, rider_return_pay, rider_peak_pay, eta_minutes, restaurant_id';

export function toBatchableOrder(row: BatchOrderRow): BatchableOrder {
  return {
    id: row.id,
    order_status: row.order_status,
    rider_id: row.rider_id,
    batch_id: row.batch_id,
    lat: row.lat,
    lng: row.lng,
    distance_km: row.distance_km,
    rider_accepted_at: row.rider_accepted_at,
    food_ready_at: row.food_ready_at,
  };
}

/**
 * Shared server-side reader for owner combine recommendations.
 * Callers must enforce verifyAdminSession() and resolve the request tenant.
 */
export async function readBatchRecommendations(
  tenantId: string | null,
): Promise<{ success: boolean; data?: BatchRecommendationResult[]; error?: string }> {
  try {
    let resto: LatLng;
    try {
      resto = getRestoCoordinates();
    } catch {
      return { success: false, error: 'Restaurant location is not configured' };
    }

    let candidatesQuery = supabaseAdmin.from('orders').select(BATCH_ORDER_COLS);
    if (tenantId) {
      candidatesQuery = candidatesQuery.eq('restaurant_id', tenantId);
    }
    const { data: candidates, error: candError } = await candidatesQuery
      .eq('order_status', 'ready')
      .is('rider_id', null)
      .is('rapido_booked_at', null)
      .is('batch_id', null)
      .is('deleted_at', null);

    if (candError) return { success: false, error: candError.message };
    if (!candidates || candidates.length === 0) return { success: true, data: [] };

    let anchorQuery = supabaseAdmin.from('orders').select(BATCH_ORDER_COLS);
    if (tenantId) {
      anchorQuery = anchorQuery.eq('restaurant_id', tenantId);
    }
    const { data: anchorRows, error: anchorError } = await anchorQuery
      .in('order_status', ['preparing', 'ready'])
      .not('rider_id', 'is', null)
      .is('batch_id', null)
      .is('deleted_at', null);

    if (anchorError) return { success: false, error: anchorError.message };
    if (!anchorRows || anchorRows.length === 0) return { success: true, data: [] };

    const riderIds = Array.from(
      new Set(
        (anchorRows as BatchOrderRow[])
          .map((a) => a.rider_id)
          .filter((id): id is string => id !== null)
      )
    );

    const { data: riderRows, error: riderError } = await supabaseAdmin
      .from('riders')
      .select('id, name, current_location, is_online, is_active')
      .in('id', riderIds);

    if (riderError) return { success: false, error: riderError.message };

    // Only online + active riders can anchor a batch (E4: offline rider ⇒ no offer).
    const riderLookup = new Map(
      (riderRows || [])
        .filter((r) => r.is_online === true && r.is_active !== false)
        .map((r) => [r.id, r.name || ''] as const)
    );

    const anchors = (anchorRows as BatchOrderRow[]).map(toBatchableOrder);

    // Only riders with exactly one active solo order can anchor a batch.
    const byRider = new Map<string, BatchableOrder[]>();
    for (const anchor of anchors) {
      if (anchor.rider_id === null) continue;
      const group = byRider.get(anchor.rider_id) ?? [];
      group.push(anchor);
      byRider.set(anchor.rider_id, group);
    }
    const singleAnchors: Array<{ riderId: string; orderA: BatchableOrder; orderARow: BatchOrderRow }> = [];
    const anchorRowById = new Map((anchorRows as BatchOrderRow[]).map((r) => [r.id, r] as const));
    for (const [riderId, orders] of byRider) {
      if (orders.length !== 1) continue;
      if (!riderLookup.has(riderId)) continue;
      singleAnchors.push({ riderId, orderA: orders[0], orderARow: anchorRowById.get(orders[0].id)! });
    }

    // BUG-061 Option A: pre-filter haversine, ONE matrix call, debounced snapshot.
    const pairs: GatePair[] = [];
    const riderByPairKey = new Map<string, string>();
    for (const candidate of candidates as BatchOrderRow[]) {
      const orderB = toBatchableOrder(candidate);
      if (orderB.lat == null || orderB.lng == null) continue;
      for (const anchor of singleAnchors) {
        if (anchor.orderA.lat == null || anchor.orderA.lng == null) continue;
        const anchorRow = anchorRowById.get(anchor.orderA.id);
        if (!anchorRow) continue;
        if ((anchorRow.restaurant_id ?? null) !== (candidate.restaurant_id ?? null)) continue;
        if (tenantId && candidate.restaurant_id !== tenantId) continue;
        const key = `${anchor.orderA.id}:${orderB.id}`;
        pairs.push({
          key,
          orderA: {
            id: anchor.orderA.id,
            lat: anchor.orderA.lat,
            lng: anchor.orderA.lng,
            distance_km: anchor.orderA.distance_km,
            duration_seconds: anchorRow.duration_seconds,
            prep_deadline: anchorRow.prep_deadline,
            order_status: anchorRow.order_status,
          },
          orderB: {
            id: orderB.id,
            lat: orderB.lat,
            lng: orderB.lng,
            distance_km: orderB.distance_km,
            duration_seconds: candidate.duration_seconds,
            prep_deadline: candidate.prep_deadline,
            order_status: candidate.order_status,
          },
        });
        riderByPairKey.set(key, anchor.riderId);
      }
    }

    const verdicts = await resolveBatchGate(
      'owner:recommendations',
      resto,
      pairs,
      estimateOnlyMatrixFetch,
      { includeFirstPrep: true }
    );

    const results: BatchRecommendationResult[] = [];
    for (const p of pairs) {
      const verdict = verdicts.get(p.key);
      if (!verdict || !verdict.feasible) continue;
      const riderId = riderByPairKey.get(p.key)!;
      results.push({
        kind: 'combine',
        orderBId: p.orderB.id,
        riderId,
        riderName: riderLookup.get(riderId) || '',
        orderAId: p.orderA.id,
        tripKm: Math.round(verdict.tripKm * 100) / 100,
      });
    }
    return { success: true, data: results };
  } catch (err) {
    logger.error('[readBatchRecommendations] failed:', err);
    return { success: false, error: 'Failed to load batch recommendations' };
  }
}

/**
 * Shared server-side reader for post-hoc merge alerts.
 * Callers must enforce verifyAdminSession() and resolve the request tenant.
 */
export async function readLostBatchAlerts(
  tenantId: string | null,
): Promise<{ success: boolean; data?: LostBatchAlert[]; error?: string }> {
  try {
    let resto: LatLng;
    try {
      resto = getRestoCoordinates();
    } catch {
      return { success: false, error: 'Restaurant location is not configured' };
    }

    let heldQuery = supabaseAdmin.from('orders').select(BATCH_ORDER_COLS);
    if (tenantId) {
      heldQuery = heldQuery.eq('restaurant_id', tenantId);
    }
    const { data: heldRows, error: heldError } = await heldQuery
      .in('order_status', ['preparing', 'ready'])
      .not('rider_id', 'is', null)
      .is('rapido_booked_at', null)
      .is('batch_id', null)
      .is('deleted_at', null);

    if (heldError) return { success: false, error: heldError.message };
    if (!heldRows || heldRows.length === 0) return { success: true, data: [] };

    const typedHeldRows = heldRows as BatchOrderRow[];

    const riderIds = Array.from(
      new Set(
        typedHeldRows
          .map((o) => o.rider_id)
          .filter((id): id is string => id !== null)
      )
    );

    const { data: riderRows, error: riderError } = await supabaseAdmin
      .from('riders')
      .select('id, name, is_active')
      .in('id', riderIds);

    if (riderError) return { success: false, error: riderError.message };

    // Inactive riders excluded; online ignored per G1 (stops already held).
    const riderLookup = new Map(
      (riderRows || [])
        .filter((r) => r.is_active !== false)
        .map((r) => [r.id, r.name || ''])
    );

    const held = typedHeldRows
      .map(toBatchableOrder)
      .filter((o) => o.rider_id !== null && riderLookup.has(o.rider_id));
    const heldRowById = new Map(typedHeldRows.map((r) => [r.id, r] as const));
    const pairsFromFindLostBatchPairs = findLostBatchPairs(held);

    const pairs: GatePair[] = [];
    const riderByPairKey = new Map<string, string>();
    for (const lostPair of pairsFromFindLostBatchPairs) {
      const rowA = heldRowById.get(lostPair.orderA.id);
      const rowB = heldRowById.get(lostPair.orderB.id);
      if (!rowA || !rowB) continue;
      if ((rowA.restaurant_id ?? null) !== (rowB.restaurant_id ?? null)) continue;
      if (tenantId && rowA.restaurant_id !== tenantId) continue;
      const key = `${lostPair.orderA.id}:${lostPair.orderB.id}`;
      pairs.push({
        key,
        orderA: {
          id: lostPair.orderA.id,
          lat: lostPair.orderA.lat,
          lng: lostPair.orderA.lng,
          distance_km: lostPair.orderA.distance_km,
          duration_seconds: rowA.duration_seconds,
          prep_deadline: rowA.prep_deadline,
          order_status: rowA.order_status,
        },
        orderB: {
          id: lostPair.orderB.id,
          lat: lostPair.orderB.lat,
          lng: lostPair.orderB.lng,
          distance_km: lostPair.orderB.distance_km,
          duration_seconds: rowB.duration_seconds,
          prep_deadline: rowB.prep_deadline,
          order_status: rowB.order_status,
        },
      });
      riderByPairKey.set(key, lostPair.riderId);
    }

    const verdicts = await resolveBatchGate(
      'owner:alerts',
      resto,
      pairs,
      estimateOnlyMatrixFetch,
      { includeFirstPrep: true }
    );

    const alerts: LostBatchAlert[] = [];
    const payoutCache = new Map<string, Awaited<ReturnType<typeof getRiderPayoutConfig>>>();
    const getConfigFor = async (key: string) => {
      let cfg = payoutCache.get(key);
      if (!cfg) {
        cfg = await getRiderPayoutConfig(key || null);
        payoutCache.set(key, cfg);
      }
      return cfg;
    };

    for (const p of pairs) {
      const verdict = verdicts.get(p.key);
      if (!verdict || !verdict.feasible) continue;
      const riderId = riderByPairKey.get(p.key)!;
      const rowA = heldRowById.get(p.orderA.id);
      const rowB = heldRowById.get(p.orderB.id);
      const tenantKey = rowA?.restaurant_id ?? rowB?.restaurant_id ?? tenantId ?? '';
      const cfg = await getConfigFor(tenantKey);
      const distA =
        rowA?.distance_km != null && Number.isFinite(Number(rowA.distance_km))
          ? Number(rowA.distance_km)
          : verdict.distA;
      const distB =
        rowB?.distance_km != null && Number.isFinite(Number(rowB.distance_km))
          ? Number(rowB.distance_km)
          : verdict.distB;

      const baseA = rowA
        ? resolveOrderBasePay({
            rider_base_pay: rowA.rider_base_pay,
            rider_earning: rowA.rider_earning,
          })
        : null;
      const baseB = rowB
        ? resolveOrderBasePay({
            rider_base_pay: rowB.rider_base_pay,
            rider_earning: rowB.rider_earning,
          })
        : null;

      const tripA = calculateTripPayout(distA, cfg, { frozenPeakPay: rowA?.rider_peak_pay ?? 0 });
      const tripB = calculateTripPayout(distB, cfg, { frozenPeakPay: rowB?.rider_peak_pay ?? 0 });
      const soloA =
        rowA?.rider_earning != null && Number.isFinite(Number(rowA.rider_earning))
          ? Number(rowA.rider_earning)
          : (baseA ?? tripA.basePay) + tripA.returnPay + tripA.peakPay;
      const soloB =
        rowB?.rider_earning != null && Number.isFinite(Number(rowB.rider_earning))
          ? Number(rowB.rider_earning)
          : (baseB ?? tripB.basePay) + tripB.returnPay + tripB.peakPay;

      const firstIsA = verdict.firstIsA !== false;
      const firstRow = firstIsA ? rowA : rowB;
      const secondRow = firstIsA ? rowB : rowA;
      const distFirst = firstIsA ? distA : distB;
      const distSecond = firstIsA ? distB : distA;
      const baseFirst = firstIsA ? baseA : baseB;
      const baseSecond = firstIsA ? baseB : baseA;
      const priced = priceTrip(distFirst, distSecond, cfg, {
        basePayA: baseFirst,
        basePayB: baseSecond,
        peakPayA: firstRow?.rider_peak_pay ?? 0,
        peakPayB: secondRow?.rider_peak_pay ?? 0,
      });

      alerts.push({
        kind: 'merge',
        riderId,
        riderName: riderLookup.get(riderId) || '',
        orderAId: p.orderA.id,
        orderBId: p.orderB.id,
        tripKm: Math.round(verdict.tripKm * 100) / 100,
        soloA,
        soloB,
        tripEarning: priced.tripEarning,
      });
    }
    return { success: true, data: alerts };
  } catch (err) {
    logger.error('[readLostBatchAlerts] failed:', err);
    return { success: false, error: 'Failed to load lost-batch alerts' };
  }
}

/**
 * Order ids with a pending food-return, scoped to the request tenant.
 */
export async function readPendingReturnOrderIds(
  tenantId: string | null,
): Promise<{ success: boolean; data?: string[]; error?: string }> {
  try {
    let query = supabaseAdmin
      .from('order_returns')
      .select('order_id')
      .eq('status', 'pending');
    if (tenantId) {
      query = query.eq('restaurant_id', tenantId);
    }
    const { data, error } = await query;
    if (error) return { success: false, error: error.message };
    return { success: true, data: (data ?? []).map((r) => r.order_id) };
  } catch (err) {
    logger.error('[readPendingReturnOrderIds] failed:', err);
    return { success: false, error: 'Failed to load returns' };
  }
}

/**
 * S2-07: recently resolved returns with no penalty yet. The owner can file a
 * capped, evidence-backed penalty for up to seven days after the return.
 */
export async function readReturnPenaltyCandidates(
  tenantId: string | null,
): Promise<{ success: boolean; data?: ReturnPenaltyCandidate[]; error?: string }> {
  const sevenDaysAgo = new Date(
    Date.now() - RETURN_PENALTY_WINDOW_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();

  try {
    let query = supabaseAdmin
      .from('order_returns')
      .select('order_id, status, created_at, orders(cancellation_refund_amount)')
      .in('status', ['returned', 'force_closed'])
      .eq('penalty_amount', 0)
      .gte('created_at', sevenDaysAgo);
    if (tenantId) {
      query = query.eq('restaurant_id', tenantId);
    }

    const { data, error } = await query;
    if (error) return { success: false, error: error.message };

    const rows = (data ?? []) as unknown as Array<{
      order_id: string;
      status: string;
      created_at: string;
      orders:
        | { cancellation_refund_amount: number | null }
        | Array<{ cancellation_refund_amount: number | null }>
        | null;
    }>;

    const candidates = rows
      .map((row) => {
        const joined = Array.isArray(row.orders) ? row.orders[0] : row.orders;
        const cap = Number(joined?.cancellation_refund_amount);
        return {
          orderId: row.order_id,
          status: row.status as ReturnPenaltyCandidate['status'],
          createdAt: row.created_at,
          maxPenalty: Number.isFinite(cap) ? Math.max(0, cap) : 0,
        };
      })
      .filter((row) => row.maxPenalty > 0);

    return { success: true, data: candidates };
  } catch (err) {
    logger.error('[readReturnPenaltyCandidates] failed:', err);
    return { success: false, error: 'Failed to load return penalties' };
  }
}
