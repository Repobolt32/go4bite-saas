import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { tenantDb } from '@/lib/tenantDb';
import { logger } from '@/lib/logger';

export interface UnreachableSweepResult {
  /**
   * #214: always 0. The 7-minute wait is a declaration gate for the rider (and
   * #217's guarded declaration), never a background auto-cancel trigger.
   */
  resolved: number;
  /** Open reports whose order was already delivered/cancelled, closed inert. */
  closed: number;
  /** Reads that failed or lost a race. */
  skipped: number;
}

interface OpenReportRow {
  id: string;
  order_id: string;
  rider_id: string;
  report_kind: string | null;
  cancel_due_at: string | null;
  wait_started_at: string | null;
}

/**
 * #214: customer-unavailable stale-case sweep.
 *
 * Legacy 5-minute auto-cancel is retired: a due report is left open so the
 * rider (or the owner) can act on it, and no money moves from cron. The sweep
 * only closes reports whose order has already left out_for_delivery without a
 * terminal trigger (e.g. deleted order or pre-trigger legacy rows).
 */
export async function sweepCustomerUnreachableReports(
  _opts: { now?: Date } = {},
): Promise<UnreachableSweepResult> {
  const nowIso = new Date().toISOString();

  const { data: tenants, error: tenantsError } = await supabaseAdmin
    .from('restaurants')
    .select('id');
  if (tenantsError) {
    throw new Error(`unreachable sweep tenant read failed: ${tenantsError.message}`);
  }

  let closed = 0;
  let skipped = 0;

  for (const tenant of (tenants ?? []) as { id: string }[]) {
    const { data: reports, error: readError } = await tenantDb(tenant.id)
      .select(
        'order_unreachable_reports',
        'id, order_id, rider_id, report_kind, cancel_due_at, wait_started_at',
      )
      .eq('status', 'open');

    if (readError) {
      logger.error(`[unreachableSweep] report read failed for tenant ${tenant.id}:`, readError);
      skipped++;
      continue;
    }

    for (const report of (reports ?? []) as unknown as OpenReportRow[]) {
      const { data: orderData, error: orderError } = await tenantDb(tenant.id)
        .select('orders', 'id, order_status, rider_id')
        .eq('id', report.order_id)
        .maybeSingle();
      if (orderError) {
        logger.error(`[unreachableSweep] order read failed for ${report.order_id}:`, orderError);
        skipped++;
        continue;
      }
      const order = orderData as { order_status?: string | null; rider_id?: string | null } | null;

      if (!order || order.order_status !== 'out_for_delivery') {
        const { data: updated, error: closeError } = await tenantDb(tenant.id)
          .update('order_unreachable_reports', {
            status: 'owner_resolved',
            outcome: order
              ? order.order_status === 'delivered'
                ? 'delivered'
                : order.order_status === 'cancelled'
                  ? 'cancelled'
                  : null
              : null,
            resolved_at: nowIso,
            resolved_by: 'system_stale',
            resolution_note: 'order_already_closed',
          })
          .eq('id', report.id)
          .eq('status', 'open')
          .select('id');
        if (closeError) {
          logger.error(`[unreachableSweep] stale close failed for report ${report.id}:`, closeError);
          skipped++;
        } else if ((updated ?? []).length > 0) {
          closed++;
        }
      }
      // An out_for_delivery open report is left untouched — never auto-cancel.
    }
  }

  return { resolved: 0, closed, skipped };
}
