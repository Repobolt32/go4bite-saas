import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { checkCronAuth } from '@/lib/cronAuth';
import { recordCronHeartbeat } from '@/lib/cronHeartbeat';

/**
 * HUNT-015a: production caller for the stuck-refund sweep. The server action
 * requires an admin session cookie, which cron has — so this secret-guarded
 * route invokes the session-free core instead.
 */
export async function GET(req: NextRequest) {
  const auth = checkCronAuth(req);
  if (!auth.ok) {
    if (auth.status === 503) logger.error(`[cron/recover-refunds] ${auth.error}`);
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  if (!process.env.RAZORPAY_KEY_ID) {
    // Env not set — fall back to owner-saved dashboard credentials.
    let dashboardConfigured = false;
    try {
      const creds = await import('@/lib/razorpayCredentials');
      dashboardConfigured =
        typeof creds.isRazorpayConfigured === 'function' && (await creds.isRazorpayConfigured());
    } catch {
      dashboardConfigured = false;
    }
    if (!dashboardConfigured) {
      await recordCronHeartbeat('recover-refunds', 'skipped', 'razorpay-not-configured');
      return NextResponse.json({ ok: true, skipped: 'razorpay-not-configured' });
    }
  }
  try {
    const { runRefundRecovery } = await import('@/app/actions/ownerActions');
    const result = await runRefundRecovery();
    if (!result.success) {
      if (result.error === 'Payment provider is not configured') {
        await recordCronHeartbeat('recover-refunds', 'skipped', 'razorpay-not-configured');
        return NextResponse.json({ ok: true, skipped: 'razorpay-not-configured' });
      }
      logger.error('[cron/recover-refunds] sweep failed:', result.error);
      await recordCronHeartbeat('recover-refunds', 'error', result.error);
      return NextResponse.json({ error: result.error }, { status: 500 });
    }
    logger.log(
      `[cron/recover-refunds] recovered=${result.recovered} reverted=${result.reverted} autoRefunded=${result.autoRefunded}`,
    );
    await recordCronHeartbeat('recover-refunds', 'ok', result);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    logger.error('[cron/recover-refunds] internal error:', err);
    await recordCronHeartbeat('recover-refunds', 'error', err instanceof Error ? err.message : 'internal error');
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
