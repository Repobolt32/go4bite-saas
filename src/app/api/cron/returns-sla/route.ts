import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { logger } from '@/lib/logger';
import { checkCronAuth } from '@/lib/cronAuth';
import { recordCronHeartbeat } from '@/lib/cronHeartbeat';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const auth = checkCronAuth(req);
  if (!auth.ok) {
    if (auth.status === 503) logger.error(`[cron/returns-sla] ${auth.error}`);
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const { data, error } = await supabaseAdmin.rpc('force_close_stale_returns', {
      p_timeout_minutes: Number(process.env.RETURN_FORCE_CLOSE_MINUTES ?? 20),
    });

    if (error) {
      logger.error('[cron/returns-sla] RPC failed:', error);
      await recordCronHeartbeat('returns-sla', 'error', error.message);
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    const closed = Number(data ?? 0);
    logger.log(`[cron/returns-sla] closed=${closed}`);
    await recordCronHeartbeat('returns-sla', 'ok', { closed });
    return NextResponse.json({ ok: true, closed });
  } catch (err) {
    logger.error('[cron/returns-sla] internal error:', err);
    await recordCronHeartbeat('returns-sla', 'error', err instanceof Error ? err.message : 'internal error');
    return NextResponse.json({ error: 'Returns SLA sweep failed' }, { status: 500 });
  }
}
