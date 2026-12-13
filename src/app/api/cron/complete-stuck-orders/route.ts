import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { logger } from '@/lib/logger';
import { checkCronAuth } from '@/lib/cronAuth';
import { recordCronHeartbeat } from '@/lib/cronHeartbeat';

/**
 * Closes riderless out_for_delivery orders that have been open for >2 hours.
 * These are Rapido orders (or manual dispatches) where the owner forgot to
 * mark delivered. The DB function auto_complete_stuck_orders(p_restaurant_id)
 * does the actual per-tenant update so the logic is testable in isolation.
 *
 * S4-09: the RPC takes an explicit tenant. This system cron enumerates active
 * tenants and passes each tenant's id; it never runs a cross-tenant sweep.
 *
 * Rider-assigned stuck orders are NOT auto-completed here — they require
 * settlement through the rider's deliver_order path.
 */
export async function GET(req: NextRequest) {
  const auth = checkCronAuth(req);
  if (!auth.ok) {
    if (auth.status === 503) logger.error(`[cron/complete-stuck-orders] ${auth.error}`);
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const { data: tenants, error: tenantsError } = await supabaseAdmin
      .from('restaurants')
      .select('id')
      .eq('status', 'active');

    if (tenantsError) {
      logger.error('[cron/complete-stuck-orders] tenant read failed:', tenantsError);
      await recordCronHeartbeat('complete-stuck-orders', 'error', tenantsError.message);
      return NextResponse.json({ error: 'Tenant read failed' }, { status: 500 });
    }

    let completed = 0;
    for (const tenant of (tenants ?? []) as { id: string }[]) {
      const { data, error } = await supabaseAdmin.rpc('auto_complete_stuck_orders', {
        p_restaurant_id: tenant.id,
      });

      if (error) {
        logger.error(
          `[cron/complete-stuck-orders] RPC failed for tenant ${tenant.id}:`,
          error,
        );
        await recordCronHeartbeat('complete-stuck-orders', 'error', error.message);
        return NextResponse.json({ error: 'RPC failed', detail: error.message }, { status: 500 });
      }

      completed += Number(data ?? 0);
    }

    logger.log(`[cron/complete-stuck-orders] auto-completed ${completed} stuck orders`);
    await recordCronHeartbeat('complete-stuck-orders', 'ok', { completed });
    return NextResponse.json({ ok: true, completed });
  } catch (err) {
    logger.error('[cron/complete-stuck-orders] internal error:', err);
    await recordCronHeartbeat('complete-stuck-orders', 'error', err instanceof Error ? err.message : 'internal error');
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
