import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { checkCronAuth } from '@/lib/cronAuth';
import { recordCronHeartbeat } from '@/lib/cronHeartbeat';
import { replayStaleWebhookEvents } from '@/lib/webhookReplay';

export async function GET(req: NextRequest) {
  const auth = checkCronAuth(req);
  if (!auth.ok) {
    if (auth.status === 503) logger.error(`[cron/reconcile-webhook-events] ${auth.error}`);
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const summary = await replayStaleWebhookEvents();
    logger.log(
      `[cron/reconcile-webhook-events] replayed=${summary.replayed} ok=${summary.ok} failed=${summary.failed}`
    );
    await recordCronHeartbeat('reconcile-webhook-events', 'ok', summary);
    return NextResponse.json(summary);
  } catch (err) {
    logger.error('[cron/reconcile-webhook-events] sweep error:', err);
    await recordCronHeartbeat(
      'reconcile-webhook-events',
      'error',
      err instanceof Error ? err.message : 'sweep error'
    );
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
