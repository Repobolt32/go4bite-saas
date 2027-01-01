import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { tenantDb } from '@/lib/tenantDb';
import { logger } from '@/lib/logger';
import { RETURN_FORCE_CLOSE_MINUTES } from '@/lib/cancellation';

export interface ReturnSweepResult {
  /** Returns with handback proof that auto-resolved as `returned`. */
  returned: number;
  /** Returns with no handback proof that auto-closed as `force_closed`. */
  forceClosed: number;
}

/**
 * S2-07: the minute-granularity return sweep.
 *
 * A pending return is resolved after `RETURN_FORCE_CLOSE_MINUTES`
 * (env-configurable, default 20 minutes):
 * - if the rider already stamped `handed_back_at`, it resolves as `returned`;
 * - otherwise it force-closes.
 *
 * The sweep itself sets no penalty; the owner can record one during manual
 * resolution or file one separately within the seven-day window.
 *
 * The read/write is tenant-scoped through the gatekeeper. The sweep is a
 * system operation across tenants, so it enumerates active tenants instead of
 * trusting a caller-supplied tenant. The SQL force-close RPC takes the same
 * explicit tenant, so one restaurant's stale returns never touch another's.
 */
export async function sweepStaleReturns(
  opts: { now?: Date; timeoutMinutes?: number } = {},
): Promise<ReturnSweepResult> {
  const timeoutMinutes = opts.timeoutMinutes ?? RETURN_FORCE_CLOSE_MINUTES;
  if (!Number.isFinite(timeoutMinutes) || timeoutMinutes <= 0) {
    throw new Error('sweepStaleReturns: timeoutMinutes must be a positive number');
  }

  const now = opts.now ?? new Date();
  const nowIso = now.toISOString();
  const cutoff = new Date(now.getTime() - timeoutMinutes * 60_000).toISOString();

  const { data: tenants, error: tenantsError } = await supabaseAdmin
    .from('restaurants')
    .select('id')
    .eq('status', 'active');
  if (tenantsError) {
    throw new Error(`return sweep tenant read failed: ${tenantsError.message}`);
  }

  let returned = 0;
  let forceClosed = 0;
  for (const tenant of (tenants ?? []) as { id: string }[]) {
    const { data: handedBack, error: readError } = await tenantDb(tenant.id)
      .select('order_returns', 'id')
      .eq('status', 'pending')
      .not('handed_back_at', 'is', null)
      // S3: a batch return waits for its survivor; a NULL clock is not yet due.
      .not('clock_started_at', 'is', null)
      .lt('clock_started_at', cutoff);

    if (readError) {
      logger.error(`[returnSweep] handed-back read failed for tenant ${tenant.id}:`, readError);
      continue;
    }

    for (const row of (handedBack ?? []) as unknown as { id: string }[]) {
      const { data: updated, error: updateError } = await tenantDb(tenant.id)
        .update('order_returns', {
          status: 'returned',
          confirmed_by: 'system_auto_close',
          confirmed_at: nowIso,
        })
        .eq('id', row.id)
        .eq('status', 'pending')
        .not('handed_back_at', 'is', null)
        .select('id');

      if (updateError) {
        logger.error(`[returnSweep] handed-back resolve failed for return ${row.id}:`, updateError);
        continue;
      }
      returned += updated?.length ?? 0;
    }

    // S4-09: force-close takes the tenant explicitly, so the system sweep
    // enumerates active tenants and never runs a cross-tenant update.
    const { data, error } = await supabaseAdmin.rpc('force_close_stale_returns', {
      p_restaurant_id: tenant.id,
      p_timeout_minutes: timeoutMinutes,
    });
    if (error) {
      throw new Error(
        `force_close_stale_returns failed for tenant ${tenant.id}: ${error.message}`,
      );
    }
    forceClosed += Number(data ?? 0);
  }

  return { returned, forceClosed };
}
