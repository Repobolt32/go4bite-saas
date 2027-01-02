import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { tenantDb, type TenantUpdate } from '@/lib/tenantDb';
import { logger } from '@/lib/logger';
import {
  DEFAULT_RIDER_PAYOUT,
  buildDissolvedSurvivorPayoutPatch,
  calculateTripPayout,
  DEFAULT_PEAK_PAY_AMOUNT,
  DEFAULT_RETURN_PAY_PER_KM,
  type RiderPayoutConfig,
} from '@/lib/riderPayout';
import { getRiderPayoutConfig } from '@/lib/riderPayoutConfig';
import { estimateRoadRoute } from '@/lib/batch';
import { getGoogleMapsRouteData } from '@/lib/distanceRoutes';
import { fetchLegRouteCached, legRouteKey } from '@/lib/tripRouteCache';

/**
 * S2-10 / #148: pre-dispatch batch dissolution.
 *
 * A batch only survives while both stops are still pre-dispatch. When a
 * customer or owner cancels one stop before dispatch, the survivor goes back to
 * being a solo order:
 *   - batch_id / batch_index are cleared;
 *   - rider pay is restored to the survivor's own frozen rider_base_pay (or
 *     stored rider_earning / tenant rider config fallback, never delivery_fee);
 *   - the stop-2 ETA that combine rewrote is restored from the snapshot the
 *     combine stored on the batch audit row;
 *   - the batch audit row is removed.
 *
 * A stage-3 (dispatched) cancellation must NOT call this: the trip already
 * started and the survivor keeps its batched pay/ETA.
 */

interface BatchSoloEtaRow {
  solo_eta_snapshot?: unknown;
}

interface SoloEtaSnapshot {
  duration_seconds: number | null;
  eta_minutes: number | null;
}

interface SurvivorRow {
  id: string;
  order_status: string | null;
  rider_base_pay?: number | string | null;
  rider_return_pay?: number | string | null;
  rider_peak_pay?: number | string | null;
  rider_earning?: number | string | null;
  distance_km?: number | string | null;
}

export interface DissolveBatchInput {
  batchId: string;
  cancelledOrderId: string;
  restaurantId: string;
}

export interface DissolveBatchResult {
  success: boolean;
  error?: string;
  survivorId?: string | null;
}

function toWholeNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.round(value);
}

/** Read the pre-batch solo ETA the combine stored for the later stop. */
export function readSoloEtaSnapshot(
  snapshot: unknown,
  survivorId: string,
): SoloEtaSnapshot | null {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
  const raw = (snapshot as Record<string, unknown>)[survivorId];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const entry = raw as { duration_seconds?: unknown; eta_minutes?: unknown };
  const duration_seconds = toWholeNumber(entry.duration_seconds);
  const eta_minutes = toWholeNumber(entry.eta_minutes);
  if (duration_seconds === null && eta_minutes === null) return null;
  return { duration_seconds, eta_minutes };
}

/**
 * Dissolve `batchId` and restore the surviving stop, scoped to the cancelled
 * order's tenant. Returns the survivor id when one was restored.
 */
export async function dissolveBatchOnPreDispatchCancel(
  input: DissolveBatchInput,
): Promise<DissolveBatchResult> {
  const { batchId, cancelledOrderId, restaurantId } = input;
  try {
    // The audit row stores the pre-batch solo ETA for the later stop. It is not
    // a tenant table in the gatekeeper; the tenant predicate is explicit.
    const { data: batchRow, error: batchError } = await supabaseAdmin
      .from('batches')
      .select('solo_eta_snapshot')
      .eq('id', batchId)
      .eq('restaurant_id', restaurantId)
      .maybeSingle();

    if (batchError) {
      return { success: false, error: `batch read failed: ${batchError.message}` };
    }

    const { data, error: selectError } = await tenantDb(restaurantId)
      .select(
        'orders',
        'id, order_status, rider_base_pay, rider_return_pay, rider_peak_pay, rider_earning, distance_km',
      )
      .eq('batch_id', batchId)
      .neq('id', cancelledOrderId);

    if (selectError) {
      return { success: false, error: `survivor select failed: ${selectError.message}` };
    }

    const survivors = (data ?? []) as unknown as SurvivorRow[];
    let restoredSurvivorId: string | null = null;
    let cachedPayoutConfig: Awaited<ReturnType<typeof getRiderPayoutConfig>> | null = null;

    // orders.batch_id is ON DELETE RESTRICT: the cancelled row must let go of
    // the batch before the audit row can be removed.
    const { error: cancelledClearError } = await tenantDb(restaurantId)
      .update('orders', { batch_id: null, batch_index: null })
      .eq('id', cancelledOrderId)
      .eq('batch_id', batchId);

    if (cancelledClearError) {
      return {
        success: false,
        error: `cancelled order batch clear failed: ${cancelledClearError.message}`,
      };
    }

    for (const survivor of survivors) {
      if (survivor.order_status === 'delivered' || survivor.order_status === 'cancelled') {
        continue;
      }

      const patch: TenantUpdate<'orders'> = {
        batch_id: null,
        batch_index: null,
      };

      // #148 / #150: restore solo trip payout (base + return + own frozen peak).
      const dist = survivor.distance_km != null ? Number(survivor.distance_km) : Number.NaN;
      const payoutConfig =
        Number.isFinite(dist) && dist >= 0
          ? (cachedPayoutConfig ??= await getRiderPayoutConfig(restaurantId))
          : DEFAULT_RIDER_PAYOUT;
      Object.assign(patch, buildDissolvedSurvivorPayoutPatch(survivor, payoutConfig));

      const soloEta = readSoloEtaSnapshot(
        (batchRow as BatchSoloEtaRow | null)?.solo_eta_snapshot,
        survivor.id,
      );
      if (soloEta) {
        if (soloEta.duration_seconds !== null) {
          patch.duration_seconds = soloEta.duration_seconds;
        }
        if (soloEta.eta_minutes !== null) patch.eta_minutes = soloEta.eta_minutes;
      }

      const { error: updateError } = await tenantDb(restaurantId)
        .update('orders', patch)
        .eq('id', survivor.id)
        .eq('batch_id', batchId)
        .neq('order_status', 'cancelled')
        .neq('order_status', 'delivered');

      if (updateError) {
        return {
          success: false,
          error: `survivor ${survivor.id} cleanup failed: ${updateError.message}`,
        };
      }
      restoredSurvivorId = survivor.id;
    }

    const { error: deleteError } = await supabaseAdmin
      .from('batches')
      .delete()
      .eq('id', batchId)
      .eq('restaurant_id', restaurantId);

    if (deleteError) {
      return { success: false, error: `batch audit delete failed: ${deleteError.message}` };
    }

    return { success: true, survivorId: restoredSurvivorId };
  } catch (error) {
    logger.error('[dissolveBatchOnPreDispatchCancel] failed:', error);
    return { success: false, error: 'batch dissolution threw' };
  }
}


// ---------------------------------------------------------------------------
// #203: per-parcel pickup/dispatch and batch-safe cleanup helpers.
// Tenant-adapted port of the upstream batchDissolution helpers. Every DB
// read/write goes through tenantDb(tenantId) (orders/order_pickup_codes) or
// supabaseAdmin with an explicit restaurant_id predicate (batches, which is
// not in the tenant-table gatekeeper).
// ---------------------------------------------------------------------------

export interface BatchMember {
  id: string;
  order_status: string;
  distance_km: number | null;
  duration_seconds?: number | null;
  lat: number | null;
  lng: number | null;
  prep_deadline?: string | null;
  eta_minutes?: number | null;
  rider_earning?: number | null;
  rider_base_pay?: number | null;
  rider_return_pay?: number | null;
  rider_peak_pay?: number | null;
}

function toFiniteOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function survivorSnapshotArgs(member: BatchMember | null) {
  if (!member) {
    return {
      p_expected_survivor_id: null,
      p_expected_survivor_status: null,
      p_expected_survivor_distance_km: null,
      p_expected_survivor_duration_seconds: null,
      p_expected_survivor_lat: null,
      p_expected_survivor_lng: null,
      p_expected_survivor_prep_deadline: null,
      p_expected_survivor_eta_minutes: null,
      p_expected_survivor_rider_earning: null,
      p_expected_survivor_rider_base_pay: null,
      p_expected_survivor_rider_return_pay: null,
      p_expected_survivor_rider_peak_pay: null,
    };
  }
  return {
    p_expected_survivor_id: member.id,
    p_expected_survivor_status: member.order_status,
    p_expected_survivor_distance_km: toFiniteOrNull(member.distance_km),
    p_expected_survivor_duration_seconds: toFiniteOrNull(member.duration_seconds),
    p_expected_survivor_lat: toFiniteOrNull(member.lat),
    p_expected_survivor_lng: toFiniteOrNull(member.lng),
    p_expected_survivor_prep_deadline: member.prep_deadline ?? null,
    p_expected_survivor_eta_minutes: toFiniteOrNull(member.eta_minutes),
    p_expected_survivor_rider_earning: toFiniteOrNull(member.rider_earning),
    p_expected_survivor_rider_base_pay: toFiniteOrNull(member.rider_base_pay),
    p_expected_survivor_rider_return_pay: toFiniteOrNull(member.rider_return_pay),
    p_expected_survivor_rider_peak_pay: toFiniteOrNull(member.rider_peak_pay),
  };
}

export function payoutSnapshotArgs(config: RiderPayoutConfig | null) {
  if (!config) {
    return {
      p_expected_base_rate_per_km: null,
      p_expected_return_pay_enabled: null,
      p_expected_return_pay_per_km: null,
      p_expected_peak_pay_enabled: null,
      p_expected_peak_pay_start: null,
      p_expected_peak_pay_end: null,
      p_expected_peak_pay_amount: null,
    };
  }
  return {
    p_expected_base_rate_per_km: config.perKmRate,
    p_expected_return_pay_enabled: Boolean(config.returnPayEnabled),
    p_expected_return_pay_per_km: config.returnPayPerKm ?? DEFAULT_RETURN_PAY_PER_KM,
    p_expected_peak_pay_enabled: Boolean(config.peakPayEnabled),
    p_expected_peak_pay_start: config.peakPayStart ?? null,
    p_expected_peak_pay_end: config.peakPayEnd ?? null,
    p_expected_peak_pay_amount: config.peakPayAmount ?? DEFAULT_PEAK_PAY_AMOUNT,
  };
}

export interface SoloMetrics {
  earning: number | null;
  basePay: number | null;
  returnPay: number | null;
  durationSeconds: number | null;
  etaMinutes: number | null;
}

/**
 * Restore the surviving stop's solo pay and ETA after the batch dissolves.
 * Distance prefers the row's stored value; ETA needs a fresh resto→stop route
 * because the stored duration belongs to the batched trip. Falls back to the
 * advisory haversine estimate when the route is unavailable.
 */
export async function soloMetrics(
  member: BatchMember,
  tenantId: string,
  payoutConfig?: RiderPayoutConfig,
): Promise<SoloMetrics> {
  let distanceKm = Number(member.distance_km);
  let durationSeconds: number | null = null;

  if (Number.isFinite(member.lat) && Number.isFinite(member.lng)) {
    // Deferred: restoLocation evaluates unstable_cache at module scope, which
    // action unit tests importing this module do not shim.
    const { getRestoCoordinatesFromDb } = await import('@/lib/restoLocation');
    const resto = await getRestoCoordinatesFromDb(tenantId);
    const dest = { lat: member.lat as number, lng: member.lng as number };
    const route = await fetchLegRouteCached(legRouteKey(resto, dest), () =>
      getGoogleMapsRouteData(resto.lat, resto.lng, dest.lat, dest.lng),
    ).catch(() => null);

    if (route) {
      durationSeconds = route.durationSeconds;
      if (!Number.isFinite(distanceKm) || distanceKm <= 0) distanceKm = route.distanceKm;
    } else {
      const estimate = estimateRoadRoute(resto, dest);
      durationSeconds = estimate.durationSeconds;
      if (!Number.isFinite(distanceKm) || distanceKm <= 0) distanceKm = estimate.distanceKm;
    }
  }

  let earning: number | null = null;
  let basePay: number | null = null;
  let returnPay: number | null = null;
  if (Number.isFinite(distanceKm) && distanceKm > 0) {
    try {
      const frozenPeakPay = Number(member.rider_peak_pay ?? 0);
      const config = payoutConfig ?? (await getRiderPayoutConfig(tenantId));
      const payout = calculateTripPayout(distanceKm, config, { frozenPeakPay });
      earning = payout.total;
      basePay = payout.basePay;
      returnPay = payout.returnPay;
    } catch {
      earning = null;
      basePay = null;
      returnPay = null;
    }
  }

  const roundedDuration = durationSeconds === null ? null : Math.round(durationSeconds);
  return {
    earning,
    basePay,
    returnPay,
    durationSeconds: roundedDuration,
    etaMinutes: roundedDuration === null ? null : Math.max(1, Math.ceil(roundedDuration / 60)),
  };
}

export type InvalidPrePickupBatchExpectedSnapshot = {
  status: string;
  distance_km: number | null;
  duration_seconds: number | null;
  lat: number | null;
  lng: number | null;
  prep_deadline: string | null;
  eta_minutes: number | null;
  rider_earning: number | null;
  rider_base_pay: number | null;
  rider_return_pay: number | null;
  rider_peak_pay: number | null;
};

export type InvalidPrePickupBatchPayload = {
  payout: {
    rider_base_rate_per_km: number;
    return_pay_enabled: boolean;
    return_pay_per_km: number;
    peak_pay_enabled: boolean;
    peak_pay_start: string | null;
    peak_pay_end: string | null;
    peak_pay_amount: number;
  };
  survivors: Array<{
    order_id: string;
    earning: number;
    base_pay: number;
    return_pay: number;
    duration_seconds: number;
    eta_minutes: number;
    expected: InvalidPrePickupBatchExpectedSnapshot;
  }>;
};

interface InvalidBatchMemberRow extends BatchMember {
  rider_id: string | null;
  pickup_otp_verified_at: string | null;
  rider_started_at: string | null;
  pickup_issue_at: string | null;
  batch_index: number | null;
}

interface ClosedPickupCodeRow {
  order_id: string;
  closed_at: string | null;
  closed_reason: string | null;
}

type PrePickupBatchStatus = 'invalid' | 'valid' | 'protected' | 'empty' | 'missing' | 'error';

interface PrePickupBatchClassification {
  status: PrePickupBatchStatus;
  members: InvalidBatchMemberRow[];
}

function payoutPayload(config: RiderPayoutConfig): InvalidPrePickupBatchPayload['payout'] {
  return {
    rider_base_rate_per_km: config.perKmRate,
    return_pay_enabled: Boolean(config.returnPayEnabled),
    return_pay_per_km: config.returnPayPerKm ?? DEFAULT_RETURN_PAY_PER_KM,
    peak_pay_enabled: Boolean(config.peakPayEnabled),
    peak_pay_start: config.peakPayStart ?? null,
    peak_pay_end: config.peakPayEnd ?? null,
    peak_pay_amount: config.peakPayAmount ?? DEFAULT_PEAK_PAY_AMOUNT,
  };
}

function expectedSurvivorSnapshot(member: InvalidBatchMemberRow): InvalidPrePickupBatchExpectedSnapshot {
  return {
    status: member.order_status,
    distance_km: toFiniteOrNull(member.distance_km),
    duration_seconds: toFiniteOrNull(member.duration_seconds),
    lat: toFiniteOrNull(member.lat),
    lng: toFiniteOrNull(member.lng),
    prep_deadline: member.prep_deadline ?? null,
    eta_minutes: toFiniteOrNull(member.eta_minutes),
    rider_earning: toFiniteOrNull(member.rider_earning),
    rider_base_pay: toFiniteOrNull(member.rider_base_pay),
    rider_return_pay: toFiniteOrNull(member.rider_return_pay),
    rider_peak_pay: toFiniteOrNull(member.rider_peak_pay),
  };
}

async function loadPrePickupBatch(
  batchId: string,
  tenantId: string,
): Promise<PrePickupBatchClassification> {
  try {
    const tenant = tenantDb(tenantId);
    const [batchResult, memberResult] = await Promise.all([
      supabaseAdmin
        .from('batches')
        .select('id, rider_id')
        .eq('id', batchId)
        .eq('restaurant_id', tenantId)
        .single(),
      tenant
        .select(
          'orders',
          'id, order_status, rider_id, distance_km, duration_seconds, lat, lng, prep_deadline, eta_minutes, rider_earning, rider_base_pay, rider_return_pay, rider_peak_pay, pickup_otp_verified_at, rider_started_at, pickup_issue_at, batch_index',
        )
        .eq('batch_id', batchId),
    ]);

    if (memberResult.error) {
      logger.error(`[loadPrePickupBatch] member lookup failed for batch ${batchId}:`, memberResult.error);
      return { status: 'error', members: [] };
    }
    if (batchResult.error && batchResult.error.code !== 'PGRST116') {
      logger.error(`[loadPrePickupBatch] batch lookup failed for batch ${batchId}:`, batchResult.error);
      return { status: 'error', members: [] };
    }

    const members = (memberResult.data ?? []) as unknown as InvalidBatchMemberRow[];
    if (members.length === 0) return { status: 'empty', members };

    const batchExists = !batchResult.error && batchResult.data != null;
    const batchRiderId = batchExists
      ? ((batchResult.data as { rider_id?: string | null } | null)?.rider_id ?? null)
      : null;

    const { data: codeRows, error: codeError } = await tenant
      .select('order_pickup_codes', 'order_id, closed_at, closed_reason')
      .in('order_id', members.map((m) => m.id));
    if (codeError) {
      logger.error(`[loadPrePickupBatch] pickup code lookup failed for batch ${batchId}:`, codeError);
      return { status: 'error', members };
    }

    const closedCodesByOrder = new Map<string, ClosedPickupCodeRow[]>();
    for (const row of (codeRows ?? []) as unknown as ClosedPickupCodeRow[]) {
      if (!row || row.closed_at == null) continue;
      const existing = closedCodesByOrder.get(row.order_id) ?? [];
      existing.push(row);
      closedCodesByOrder.set(row.order_id, existing);
    }

    const protectedBatch = members.some((m) => {
      if (
        m.order_status === 'out_for_delivery' ||
        m.order_status === 'delivered' ||
        m.pickup_otp_verified_at != null ||
        m.rider_started_at != null
      ) {
        return true;
      }
      const codes = closedCodesByOrder.get(m.id) ?? [];
      return codes.some(
        (code) => m.order_status !== 'cancelled' || code.closed_reason !== 'cancelled',
      );
    });
    if (protectedBatch) return { status: 'protected', members };

    const validPrePickup =
      batchExists &&
      batchRiderId != null &&
      members.length === 2 &&
      new Set(members.map((m) => m.batch_index)).size === 2 &&
      members.every(
        (m) =>
          m.order_status === 'ready' &&
          m.pickup_otp_verified_at == null &&
          m.rider_started_at == null &&
          m.rider_id === batchRiderId &&
          m.pickup_issue_at == null &&
          (m.batch_index === 1 || m.batch_index === 2),
      );
    return { status: validPrePickup ? 'valid' : 'invalid', members };
  } catch (err) {
    logger.error(`[loadPrePickupBatch] unexpected failure for batch ${batchId}:`, err);
    return { status: 'error', members: [] };
  }
}

/**
 * Read-only classification used by guards that must not mutate batch metadata.
 */
export async function isInvalidPrePickupBatch(
  batchId: string | null | undefined,
  tenantId: string,
): Promise<boolean> {
  if (!batchId) return false;
  const classified = await loadPrePickupBatch(batchId, tenantId);
  return classified.status === 'invalid';
}

/**
 * Compute complete solo metrics plus expected survivor/payout snapshots only
 * for an invalid pre-pickup batch. Valid ready pairs, protected batches, and
 * any batch whose survivor metrics are incomplete return null so callers leave
 * them untouched or let the write RPC refuse safely.
 */
export async function soloMetricsForInvalidPrePickupBatch(
  batchId: string,
  tenantId: string,
): Promise<InvalidPrePickupBatchPayload | null> {
  try {
    const classified = await loadPrePickupBatch(batchId, tenantId);
    if (classified.status !== 'invalid') return null;

    const survivors = classified.members
      .filter(
        (m) =>
          m.rider_id != null &&
          m.order_status !== 'cancelled' &&
          m.order_status !== 'delivered' &&
          m.order_status !== 'out_for_delivery',
      )
      .sort((a, b) => a.id.localeCompare(b.id));
    if (survivors.length === 0) return null;

    const payoutConfig = await getRiderPayoutConfig(tenantId);
    const payloadSurvivors: InvalidPrePickupBatchPayload['survivors'] = [];

    for (const member of survivors) {
      let metrics: SoloMetrics;
      try {
        metrics = await soloMetrics(member, tenantId, payoutConfig);
      } catch (err) {
        logger.error(`[soloMetricsForInvalidPrePickupBatch] solo metrics failed for order ${member.id}:`, err);
        return null;
      }
      const { earning, basePay, returnPay, durationSeconds, etaMinutes } = metrics;
      if (
        earning === null ||
        basePay === null ||
        returnPay === null ||
        durationSeconds === null ||
        etaMinutes === null ||
        !Number.isFinite(earning) ||
        !Number.isFinite(basePay) ||
        !Number.isFinite(returnPay) ||
        !Number.isFinite(durationSeconds) ||
        !Number.isFinite(etaMinutes) ||
        earning < 0 ||
        basePay < 0 ||
        returnPay < 0 ||
        durationSeconds < 0 ||
        etaMinutes < 0
      ) {
        logger.warn(
          `[soloMetricsForInvalidPrePickupBatch] incomplete solo metrics for order ${member.id}; refusing normalization`,
        );
        return null;
      }
      payloadSurvivors.push({
        order_id: member.id,
        earning,
        base_pay: basePay,
        return_pay: returnPay,
        duration_seconds: durationSeconds,
        eta_minutes: etaMinutes,
        expected: expectedSurvivorSnapshot(member),
      });
    }

    return { payout: payoutPayload(payoutConfig), survivors: payloadSurvivors };
  } catch (err) {
    logger.error(`[soloMetricsForInvalidPrePickupBatch] unexpected failure for batch ${batchId}:`, err);
    return null;
  }
}

interface CancelCleanupRpcRow {
  ok?: boolean;
  reason?: string;
}

/**
 * Release a cancelled (or soft-deleted) stop and its surviving sibling from a
 * batch through the atomic tenant-scoped `cancel_order_batch_cleanup_v2` RPC.
 *
 * Works pre-pickup and post-partial-pickup: a collected out_for_delivery
 * survivor keeps its status/pickup proof and gets solo payout/duration/ETA
 * restored, clearing the sequential stop guard. Cancelled and delivered rows
 * never have earnings rewritten.
 *
 * Idempotent by design: a missing/already-cleared membership is a success
 * no-op — the caller's cancel must never fail because cleanup raced. Raw DB
 * errors stay in server logs; callers get a human message.
 */
export async function dissolveBatchForOrder(
  orderId: string,
  batchId: string,
  tenantId: string,
): Promise<{ success: boolean; error?: string }> {
  const failure = 'Could not release the other stop from this batch.';
  try {
    if (!tenantId) return { success: false, error: failure };
    const { data, error } = await tenantDb(tenantId)
      .select(
        'orders',
        'id, order_status, distance_km, duration_seconds, lat, lng, prep_deadline, eta_minutes, rider_earning, rider_base_pay, rider_return_pay, rider_peak_pay',
      )
      .eq('batch_id', batchId);

    if (error) {
      logger.error(`[dissolveBatchForOrder] member lookup failed for batch ${batchId}:`, error);
      return { success: false, error: failure };
    }

    const members = (data ?? []) as unknown as BatchMember[];
    if (members.length === 0) return { success: true };

    const survivor = members.find(
      (m) => m.id !== orderId && m.order_status !== 'cancelled' && m.order_status !== 'delivered',
    );
    let solo: Awaited<ReturnType<typeof soloMetrics>> | null = null;
    let payoutConfig: RiderPayoutConfig | null = null;
    if (survivor) {
      try {
        payoutConfig = await getRiderPayoutConfig(tenantId);
        solo = await soloMetrics(survivor, tenantId, payoutConfig);
      } catch (err) {
        logger.error(`[dissolveBatchForOrder] solo metrics failed for order ${survivor.id}:`, err);
      }
    }

    const { data: rpcData, error: rpcError } = await tenantDb(tenantId).rpc(
      'cancel_order_batch_cleanup_v2',
      {
        p_order_id: orderId,
        p_survivor_earning: solo?.earning ?? null,
        p_survivor_base_pay: solo?.basePay ?? null,
        p_survivor_return_pay: solo?.returnPay ?? null,
        p_survivor_duration_seconds: solo?.durationSeconds ?? null,
        p_survivor_eta_minutes: solo?.etaMinutes ?? null,
        ...survivorSnapshotArgs(survivor ?? null),
        ...payoutSnapshotArgs(survivor ? payoutConfig : null),
      },
    );

    if (rpcError) {
      logger.error(`[dissolveBatchForOrder] cancel_order_batch_cleanup_v2 failed for order ${orderId}:`, rpcError);
      return { success: false, error: failure };
    }

    const rows = (Array.isArray(rpcData) ? rpcData : rpcData ? [rpcData] : []) as CancelCleanupRpcRow[];
    const outcome = rows[0];
    if (outcome && outcome.ok === false) {
      logger.error(
        `[dissolveBatchForOrder] cancel_order_batch_cleanup_v2 refused for order ${orderId}: ${outcome.reason ?? 'unknown'}`,
      );
      return { success: false, error: failure };
    }

    return { success: true };
  } catch (err) {
    logger.error(`[dissolveBatchForOrder] unexpected failure for order ${orderId}:`, err);
    return { success: false, error: failure };
  }
}
