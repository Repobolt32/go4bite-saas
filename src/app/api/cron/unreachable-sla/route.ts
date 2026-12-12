import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { checkCronAuth } from '@/lib/cronAuth';
import { recordCronHeartbeat } from '@/lib/cronHeartbeat';

export const dynamic = 'force-dynamic';

/**
 * S3: finalize customer-unreachable reports whose five-minute wait has elapsed.
 * The sweep is tenant-enumerating, tenant-scoped, and idempotent; it also closes
 * stale open reports whose order is no longer out for delivery.
 */
export async function GET(req: NextRequest) {
  const auth = checkCronAuth(req);
  if (!auth.ok) {
    if (auth.status === 503) logger.error(`[cron/unreachable-sla] ${auth.error}`);
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const { sweepCustomerUnreachableReports } = await import('@/lib/unreachableSweep');
    const result = await sweepCustomerUnreachableReports();
    logger.log(
      `[cron/unreachable-sla] resolved=${result.resolved} closed=${result.closed} skipped=${result.skipped}`,
    );
    await recordCronHeartbeat('unreachable-sla', 'ok', result);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    logger.error('[cron/unreachable-sla] internal error:', err);
    await recordCronHeartbeat(
      'unreachable-sla',
      'error',
      err instanceof Error ? err.message : 'internal error',
    );
    return NextResponse.json({ error: 'Unreachable SLA sweep failed' }, { status: 500 });
  }
}
