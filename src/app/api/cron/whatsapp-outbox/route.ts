import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { checkCronAuth } from '@/lib/cronAuth';
import { recordCronHeartbeat } from '@/lib/cronHeartbeat';
import { runWhatsAppOutbox } from '@/lib/whatsappOutbox';
import { getRequestBaseUrl } from '@/lib/trackingToken';

export async function GET(req: NextRequest) {
  const auth = checkCronAuth(req);
  if (!auth.ok) {
    if (auth.status === 503) logger.error(`[cron/whatsapp-outbox] ${auth.error}`);
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const baseUrl = getRequestBaseUrl(req.headers);
    const summary = await runWhatsAppOutbox(10, baseUrl ? { baseUrl } : undefined);
    logger.log(`[cron/whatsapp-outbox] summary:`, summary);

    if ('skipped' in summary && summary.skipped === 'not_configured') {
      await recordCronHeartbeat('whatsapp-outbox', 'skipped', summary);
      return NextResponse.json(summary);
    }

    if (summary.failed > 0 && summary.sent === 0 && summary.claimed > 0) {
      await recordCronHeartbeat('whatsapp-outbox', 'error', summary);
    } else {
      await recordCronHeartbeat('whatsapp-outbox', 'ok', summary);
    }

    return NextResponse.json(summary);
  } catch (err) {
    logger.error('[cron/whatsapp-outbox] sweep error:', err);
    await recordCronHeartbeat(
      'whatsapp-outbox',
      'error',
      err instanceof Error ? err.message : 'sweep error'
    );
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
