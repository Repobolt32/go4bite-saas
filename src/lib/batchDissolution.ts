import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { tenantDb, type TenantUpdate } from '@/lib/tenantDb';
import { logger } from '@/lib/logger';
import { calculateTripPayout, resolveOrderBasePay } from '@/lib/riderPayout';
import { getRiderPayoutConfig } from '@/lib/riderPayoutConfig';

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
      const frozenBase = resolveOrderBasePay({
        rider_base_pay: survivor.rider_base_pay,
        rider_earning: survivor.rider_earning,
      });
      const dist = survivor.distance_km != null ? Number(survivor.distance_km) : Number.NaN;
      if (Number.isFinite(dist) && dist >= 0) {
        cachedPayoutConfig ??= await getRiderPayoutConfig(restaurantId);
        const trip = calculateTripPayout(dist, cachedPayoutConfig, {
          frozenPeakPay: survivor.rider_peak_pay ?? 0,
        });
        const basePay = frozenBase ?? trip.basePay;
        const returnPay = trip.returnPay;
        const peakPay = trip.peakPay;
        patch.rider_base_pay = basePay;
        patch.rider_return_pay = returnPay;
        patch.rider_earning = basePay + returnPay + peakPay;
      } else if (frozenBase !== null) {
        const returnPay =
          survivor.rider_return_pay != null && Number.isFinite(Number(survivor.rider_return_pay))
            ? Number(survivor.rider_return_pay)
            : 0;
        const peakPay =
          survivor.rider_peak_pay != null && Number.isFinite(Number(survivor.rider_peak_pay))
            ? Number(survivor.rider_peak_pay)
            : 0;
        patch.rider_earning = frozenBase + returnPay + peakPay;
      }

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
