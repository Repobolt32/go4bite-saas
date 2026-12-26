import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { tenantDb, type TenantUpdate } from '@/lib/tenantDb';
import { priceTrip } from '@/lib/batchPricing';
import { logger } from '@/lib/logger';

/**
 * S2-10: pre-dispatch batch dissolution.
 *
 * A batch only survives while both stops are still pre-dispatch. When a
 * customer or owner cancels one stop before dispatch, the survivor goes back to being a solo order:
 *   - batch_id / batch_index are cleared;
 *   - rider pay is restored to the survivor's own delivery fee (ADR-0005: one
 *     number, no trip discount or dead-mile term);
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
  delivery_fee: number | string | null;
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

function numericFee(value: number | string | null): number | null {
  if (value === null) return null;
  const fee = Number(value);
  if (!Number.isFinite(fee) || fee < 0) return null;
  return fee;
}

/**
 * Dissolve `batchId` and restore the surviving stop, scoped to the cancelled
 * order's tenant. Returns the survivor id when one was restored.
 */
export async function dissolveBatchForOrder(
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
      .select('orders', 'id, order_status, delivery_fee')
      .eq('batch_id', batchId)
      .neq('id', cancelledOrderId);

    if (selectError) {
      return { success: false, error: `survivor select failed: ${selectError.message}` };
    }

    const survivors = (data ?? []) as unknown as SurvivorRow[];
    let restoredSurvivorId: string | null = null;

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

      // ADR-0005: the survivor's solo pay is its own stored delivery fee.
      const soloFee = numericFee(survivor.delivery_fee);
      if (soloFee !== null) patch.rider_earning = priceTrip(soloFee, 0).tripEarning;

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
    logger.error('[dissolveBatchForOrder] failed:', error);
    return { success: false, error: 'batch dissolution threw' };
  }
}
