import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { tenantDb } from '@/lib/tenantDb';
import { logger } from '@/lib/logger';
import { resolveCustomerUnreachable } from '@/lib/unreachableService';
import { normalizeReportKind } from '@/lib/unreachable';

export interface UnreachableSweepResult {
  /** Due reports that finalized a customer-unreachable cancellation. */
  resolved: number;
  /** Open reports whose order was already delivered/cancelled, closed inert. */
  closed: number;
  /** Due reports whose resolution failed or lost a race. */
  skipped: number;
}

interface OpenReportRow {
  id: string;
  order_id: string;
  rider_id: string;
  report_kind: string | null;
  cancel_due_at: string | null;
}

/**
 * S3: the minute-granularity customer-unreachable deadline sweep.
 *
 * It enumerates tenants (never a caller-supplied tenant), reads due open
 * reports through the tenant gatekeeper, and invokes the same atomic
 * cancellation service the rider and owner paths use. The service and RPC are
 * status-guarded, so a race with the rider, owner, or a concurrent sweep
 * produces exactly one resolution.
 */
export async function sweepCustomerUnreachableReports(
  opts: { now?: Date } = {},
): Promise<UnreachableSweepResult> {
  const now = opts.now ?? new Date();
  const nowIso = now.toISOString();

  const { data: tenants, error: tenantsError } = await supabaseAdmin
    .from('restaurants')
    .select('id');
  if (tenantsError) {
    throw new Error(`unreachable sweep tenant read failed: ${tenantsError.message}`);
  }

  let resolved = 0;
  let closed = 0;
  let skipped = 0;

  for (const tenant of (tenants ?? []) as { id: string }[]) {
    const { data: reports, error: readError } = await tenantDb(tenant.id)
      .select(
        'order_unreachable_reports',
        'id, order_id, rider_id, report_kind, cancel_due_at',
      )
      .eq('status', 'open')
      .not('reported_at', 'is', null);

    if (readError) {
      logger.error(`[unreachableSweep] report read failed for tenant ${tenant.id}:`, readError);
      skipped++;
      continue;
    }

    for (const report of (reports ?? []) as unknown as OpenReportRow[]) {
      const { data: orderData } = await tenantDb(tenant.id)
        .select('orders', 'id, order_status, rider_id')
        .eq('id', report.order_id)
        .maybeSingle();
      const order = orderData as { order_status?: string | null; rider_id?: string | null } | null;

      // Close reports whose order already left out_for_delivery, without money
      // movement. The alert must not pile up after a customer/owner cancel or a
      // delivery.
      if (!order || order.order_status !== 'out_for_delivery') {
        const { data: updated, error: closeError } = await tenantDb(tenant.id)
          .update('order_unreachable_reports', {
            status: 'owner_resolved',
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
        continue;
      }

      if (
        report.cancel_due_at == null ||
        new Date(report.cancel_due_at).getTime() > now.getTime()
      ) {
        continue;
      }

      const result = await resolveCustomerUnreachable({
        tenantId: tenant.id,
        orderId: report.order_id,
        riderId: order.rider_id ?? report.rider_id,
        actor: 'system',
        resolution: 'cancelled',
        reportKind: normalizeReportKind(report.report_kind),
        note: 'customer_unreachable',
        requireReport: true,
        now,
      });

      if (result.success) {
        resolved++;
      } else if (result.outcome === 'stale' || result.outcome === 'no_report') {
        // A concurrent action won; nothing to do.
        skipped++;
      } else {
        logger.error(
          `[unreachableSweep] resolve failed for order ${report.order_id}: ${result.error ?? 'unknown'}`,
        );
        skipped++;
      }
    }
  }

  return { resolved, closed, skipped };
}
