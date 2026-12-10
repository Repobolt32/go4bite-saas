import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { classifyPaymentDivergence, type ProviderPayment } from '@/lib/paymentVerify';
import { logger } from '@/lib/logger';
import { checkCronAuth } from '@/lib/cronAuth';
import { recordCronHeartbeat } from '@/lib/cronHeartbeat';
import { toPaise } from '@/lib/billMath';

type RazorpayClient = Awaited<ReturnType<typeof import('@/lib/razorpay')['getRazorpayClient']>>;

async function loadTenantClient(tenantId: string | null): Promise<RazorpayClient | null> {
  try {
    const { getRazorpayClient } = await import('@/lib/razorpay');
    return await getRazorpayClient(tenantId);
  } catch (err) {
    logger.error('[cron/reconcile-payments] client unavailable for tenant:', err);
    return null;
  }
}

/**
 * HUNT-013: orphan/divergence reconciliation. Compares recently-touched orders
 * carrying a provider order id against provider truth and repairs:
 * captured-but-not-paid → confirm (guarded); amount-mismatch /
 * paid-but-not-captured → requires_refund for review; untraceable → reported.
 */
export async function GET(req: NextRequest) {
  const auth = checkCronAuth(req);
  if (!auth.ok) {
    if (auth.status === 503) logger.error(`[cron/reconcile-payments] ${auth.error}`);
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
      await recordCronHeartbeat('reconcile-payments', 'skipped', 'razorpay-not-configured');
      return NextResponse.json({ ok: true, skipped: 'razorpay-not-configured' });
    }
  }

  try {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data: orders, error } = await supabaseAdmin
      .from('orders')
      .select('id, payment_status, total_amount, razorpay_order_id, razorpay_payment_id, restaurant_id')
      .not('razorpay_order_id', 'is', null)
      .gte('updated_at', since);
    if (error) {
      logger.error('[cron/reconcile-payments] DB read failed:', error);
      await recordCronHeartbeat('reconcile-payments', 'error', 'database-unreachable');
      return NextResponse.json({ error: 'Database unreachable' }, { status: 500 });
    }

    const summary = {
      checked: 0,
      confirmed: 0,
      flagged: 0,
      flagFailures: 0,
      consistent: 0,
      alreadyRefunded: 0,
      untraceable: [] as string[],
    };

    for (const row of orders ?? []) {
      const o = row as {
        id: string;
        payment_status: string;
        total_amount: number;
        razorpay_order_id: string;
        razorpay_payment_id: string | null;
        restaurant_id: string | null;
      };
      summary.checked++;
      let provider: ProviderPayment | null = null;
      if (o.razorpay_payment_id) {
        try {
          const client = await loadTenantClient(o.restaurant_id ?? null);
          if (client) {
            provider = (await client.payments.fetch(o.razorpay_payment_id)) as ProviderPayment;
          }
        } catch (err) {
          logger.error(`[cron/reconcile-payments] provider fetch failed for ${o.id}:`, err);
        }
      }
      const expectedPaise = toPaise(o.total_amount);
      const verdict = classifyPaymentDivergence(o, provider, expectedPaise);

      if (verdict === 'consistent') {
        summary.consistent++;
        continue;
      }
      if (verdict === 'already-refunded') {
        // P5: a partial/full provider refund is intentional. Leave the order
        // untouched so neither this sweep nor refund recovery re-refunds it.
        summary.alreadyRefunded++;
        logger.warn(`[cron/reconcile-payments] already refunded at provider: order ${o.id}`);
        continue;
      }
      if (verdict === 'untraceable-provider-order') {
        summary.untraceable.push(o.id);
        logger.error(`[cron/reconcile-payments] untraceable: order ${o.id} (rp ${o.razorpay_order_id})`);
        continue;
      }
      if (verdict === 'captured-but-not-paid') {
        const { error: updateError, count } = await supabaseAdmin
          .from('orders')
          .update(
            {
              payment_status: 'paid',
              order_status: 'confirmed',
              razorpay_payment_id: provider!.id,
              // S1-02: the verified capture stamps the server capture time.
              paid_at: new Date().toISOString(),
            },
            { count: 'exact' },
          )
          .eq('id', o.id)
          .in('payment_status', ['pending', 'failed'])
          .neq('order_status', 'cancelled');
        if (!updateError && (count ?? 0) > 0) summary.confirmed++;
        continue;
      }
      // amount-mismatch / paid-but-not-captured: money story unclear — flag, never auto-pay.
      const { error: flagError, count: flaggedCount } = await supabaseAdmin
        .from('orders')
        .update({ payment_status: 'requires_refund' }, { count: 'exact' })
        .eq('id', o.id)
        .in('payment_status', ['pending', 'failed', 'paid']);
      if (!flagError && (flaggedCount ?? 0) > 0) {
        summary.flagged++;
        logger.warn(`[cron/reconcile-payments] ${verdict} flagged for order ${o.id}`);
      } else {
        summary.flagFailures = (summary.flagFailures ?? 0) + 1;
        logger.error(`[cron/reconcile-payments] failed to flag ${verdict} for order ${o.id}:`, flagError);
      }
    }

    await recordCronHeartbeat('reconcile-payments', 'ok', summary);
    return NextResponse.json({ ok: true, ...summary });
  } catch (err) {
    logger.error('[cron/reconcile-payments] internal error:', err);
    await recordCronHeartbeat('reconcile-payments', 'error', err instanceof Error ? err.message : 'internal error');
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
