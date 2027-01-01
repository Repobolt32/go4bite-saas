import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { checkCronAuth } from '@/lib/cronAuth';
import { recordCronHeartbeat } from '@/lib/cronHeartbeat';

export const dynamic = 'force-dynamic';

/**
 * #216: purge customer-unavailable evidence objects 7 days after case
 * resolution (or dispute close). Tenant-enumerating, tenant-scoped, DB-clock
 * eligibility, idempotent. A dispute opened before purge keeps the object.
 */
export async function GET(req: NextRequest) {
  const auth = checkCronAuth(req);
  if (!auth.ok) {
    if (auth.status === 503) logger.error(`[cron/customer-unavailable-retention] ${auth.error}`);
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const { purgeExpiredCustomerUnavailableEvidence } = await import(
      '@/lib/customerUnavailableRetention'
    );
    const result = await purgeExpiredCustomerUnavailableEvidence();
    logger.log(
      `[cron/customer-unavailable-retention] listed=${result.listed} purged=${result.purged} skipped=${result.skipped} failed=${result.failed}`,
    );
    await recordCronHeartbeat('customer-unavailable-retention', 'ok', result);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    logger.error('[cron/customer-unavailable-retention] internal error:', err);
    await recordCronHeartbeat(
      'customer-unavailable-retention',
      'error',
      err instanceof Error ? err.message : 'internal error',
    );
    return NextResponse.json({ error: 'Customer-unavailable retention failed' }, { status: 500 });
  }
}
