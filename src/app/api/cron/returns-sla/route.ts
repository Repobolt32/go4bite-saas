import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { checkCronAuth } from '@/lib/cronAuth';
import { recordCronHeartbeat } from '@/lib/cronHeartbeat';
import { sweepStaleReturns } from '@/lib/returnSweep';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const auth = checkCronAuth(req);
  if (!auth.ok) {
    if (auth.status === 503) logger.error(`[cron/returns-sla] ${auth.error}`);
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {
    // S2-07: the sweep runs every minute and resolves after the fixed
    // two-hour window. A handed-back return resolves as `returned`; the rest
    // force-close. Neither path applies a penalty.
    const result = await sweepStaleReturns();
    const closed = result.returned + result.forceClosed;

    logger.log(`[cron/returns-sla] returned=${result.returned} forceClosed=${result.forceClosed}`);
    await recordCronHeartbeat('returns-sla', 'ok', result);
    return NextResponse.json({ ok: true, closed, ...result });
  } catch (err) {
    logger.error('[cron/returns-sla] internal error:', err);
    await recordCronHeartbeat('returns-sla', 'error', err instanceof Error ? err.message : 'internal error');
    return NextResponse.json({ error: 'Returns SLA sweep failed' }, { status: 500 });
  }
}
