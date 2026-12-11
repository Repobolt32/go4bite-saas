import { revalidatePath } from 'next/cache';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { logger } from '@/lib/logger';
import { isValidUUID } from '@/lib/validation';
import { resolveRefundAmountPaise } from '@/lib/refundAmount';
import {
  committedRefundPaise,
  listProviderRefunds,
  settledRefundPaise,
} from '@/lib/refundReconciliation';
import type { Database } from '@/types/database.types';

type RazorpayClient = Awaited<ReturnType<typeof import('@/lib/razorpay')['getRazorpayClient']>>;
type OrdersRowPatch = Database['public']['Tables']['orders']['Row'] & { refunded_amount?: number | null };

export async function loadRazorpayClient(tenantId: string | null): Promise<RazorpayClient | null> {
  try {
    const { getRazorpayClient } = await import('@/lib/razorpay');
    return await getRazorpayClient(tenantId);
  } catch (err) {
    logger.error('[refundExecution] Razorpay unavailable for tenant:', err);
    return null;
  }
}

export type RefundExecutionResult =
  | { success: true; data?: unknown }
  | { success: false; error: string };

/**
 * Session-free refund core. Callers must authorize the request first.
 *
 * `expectedTenantId` is the request-path tenant, when one exists. A refund for
 * an order outside that tenant is refused as not found, so a slug-routed admin
 * can never reach another tenant's money. Apex callers pass null (legacy
 * deployment bridge).
 *
 * Amount precedence:
 * 1. Explicit `amountOverride` (admin cancellation already computed it).
 * 2. `orders.cancellation_refund_amount` (customer cancel / manual mark / cron).
 * 3. Full captured residual (legacy rows).
 * Every path is clamped to `payment.amount - payment.amount_refunded`.
 */
export async function executeRefund(
  orderId: string,
  amountOverride?: number,
  expectedTenantId?: string | null,
): Promise<RefundExecutionResult> {
  if (!isValidUUID(orderId)) {
    return { success: false, error: 'Invalid order ID' };
  }

  const orderSelectCols =
    'id, payment_status, razorpay_payment_id, restaurant_id, cancellation_refund_amount, cancellation_stage, refunded_amount' as string;
  const { data: orderRaw, error: fetchError } = await supabaseAdmin
    .from('orders')
    .select(orderSelectCols)
    .eq('id', orderId)
    .single();
  const order = orderRaw as unknown as OrdersRowPatch | null;

  if (fetchError || !order) return { success: false, error: 'Order not found' };
  if (expectedTenantId && order.restaurant_id !== expectedTenantId) {
    return { success: false, error: 'Order not found' };
  }
  if (order.payment_status !== 'paid' && order.payment_status !== 'requires_refund') {
    return { success: false, error: 'No payment to refund' };
  }
  if (!order.razorpay_payment_id) {
    return { success: false, error: 'No Razorpay payment ID found' };
  }

  const razorpay = await loadRazorpayClient(order.restaurant_id ?? null);
  if (!razorpay) {
    const { error: flagError } = await supabaseAdmin
      .from('orders')
      .update({ payment_status: 'requires_refund' })
      .eq('id', orderId)
      .eq('payment_status', 'paid');

    if (flagError) {
      logger.error('[executeRefund] Failed to flag requires_refund (provider unconfigured):', flagError);
    }
    return { success: false, error: 'Payment provider is not configured' };
  }

  let paymentAmountPaise = 0;
  let alreadyRefundedPaise = 0;
  try {
    const payment = await razorpay.payments.fetch(order.razorpay_payment_id);
    paymentAmountPaise = Number(payment.amount);
    alreadyRefundedPaise = Number(payment.amount_refunded ?? 0);
    if (!Number.isFinite(paymentAmountPaise) || paymentAmountPaise <= 0) {
      return { success: false, error: 'Invalid captured amount from Razorpay' };
    }
  } catch (err) {
    logger.error('[executeRefund] Failed to fetch payment details:', err);
    return { success: false, error: 'Failed to fetch payment details from Razorpay' };
  }

  // Issue #41: `amount_refunded` excludes refunds that are still `pending`.
  // Read the provider's refund list before deciding how much (if anything) is
  // left to submit, so an in-flight refund is never sent twice.
  const refundState = await listProviderRefunds(razorpay, order.razorpay_payment_id);
  if (!refundState.known) {
    // Without the refund list we cannot prove nothing is in flight. Fail closed;
    // the caller/sweep retries once the provider can be read.
    return { success: false, error: 'Unable to verify in-flight refunds with the payment provider' };
  }
  const settledPaise = settledRefundPaise(alreadyRefundedPaise, refundState);
  const committedPaise = committedRefundPaise(alreadyRefundedPaise, refundState);

  const overrideRupees =
    typeof amountOverride === 'number' && Number.isFinite(amountOverride) && amountOverride > 0
      ? amountOverride
      : null;

  // S1-07: the gateway fee is absorbed by the merchant and never netted from
  // the customer's refund. Execute the stored entitlement as-is, clamped to the
  // captured residual and to what is not already settled or in flight.
  const refundAmount = resolveRefundAmountPaise({
    storedRefundRupees: overrideRupees ?? order.cancellation_refund_amount,
    paymentAmountPaise,
    alreadyRefundedPaise: committedPaise,
  });

  if (refundAmount <= 0) {
    if (refundState.pendingPaise > 0) {
      // A refund covering the remaining entitlement is still in flight. Never
      // submit a second one and never close the order before the provider
      // confirms. The refund webhook / recovery sweep performs the close-out.
      revalidatePath('/admin/orders');
      revalidatePath('/admin/reports');
      return {
        success: true,
        data: { status: 'pending', amount_refunded: settledPaise, amount_pending: refundState.pendingPaise },
      };
    }
    if (settledPaise > 0) {
      // The provider already refunded the entitlement (or the whole payment).
      // Reconcile the DB instead of leaving a manual mark stuck.
      const { error: reconcileError } = await supabaseAdmin
        .from('orders')
        .update(
          {
            payment_status: 'refunded',
            refund_status: 'refunded',
            refunded_amount: settledPaise / 100,
          } as unknown as Record<string, unknown>,
          { count: 'exact' },
        )
        .eq('id', orderId);

      if (!reconcileError) {
        revalidatePath('/admin/orders');
        revalidatePath('/admin/reports');
        return { success: true, data: { status: 'refunded', amount_refunded: settledPaise } };
      }
      logger.error('[executeRefund] Provider amount already refunded but DB update failed:', reconcileError);
      return { success: false, error: 'Refund already processed but failed to update order. Contact support.' };
    }
    return { success: false, error: 'Nothing left to refund' };
  }

  // Atomic lock: claim the refund by moving to refund_processing before the
  // provider call. Concurrent callers get exactly one winner.
  const { data: claimed, error: claimError } = await supabaseAdmin
    .from('orders')
    .update({ payment_status: 'refund_processing' })
    .eq('id', orderId)
    .in('payment_status', ['paid', 'requires_refund'])
    .select()
    .single();

  if (claimError || !claimed) {
    return { success: false, error: 'Refund already in progress or completed' };
  }

  try {
    // Context7 / official SDK: payments.refund(paymentId, { amount, speed, receipt })
    // `amount` is paise.
    const refund = await razorpay.payments.refund(order.razorpay_payment_id, {
      amount: refundAmount,
      speed: 'normal',
      receipt: `refund_${order.id.slice(0, 20)}`,
    });

    // BUG-A: Razorpay refunds start 'pending' and can later fail. A resolved
    // refund() call proves the request was accepted, not that money moved, so
    // only a 'processed' receipt may close the order. Anything else keeps the
    // claimed refund_processing row open; the refund.processed webhook or the
    // recovery sweep (re-reading amount_refunded) performs the close-out.
    // The same holds while an earlier refund for this payment is still pending:
    // this attempt only covered the remainder, so the order is not settled yet.
    if (refund.status !== 'processed' || refundState.pendingPaise > 0) {
      logger.log(
        `[executeRefund] Refund ${refund.id} for order ${orderId} submitted (provider status '${refund.status}') — left in refund_processing until the provider confirms.`,
      );
      revalidatePath('/admin/orders');
      revalidatePath('/admin/reports');
      return { success: true, data: refund };
    }

    const { error: dbUpdateError } = await supabaseAdmin
      .from('orders')
      .update({
        payment_status: 'refunded',
        refund_status: 'refunded',
        refunded_amount: Number(settledPaise + refundAmount) / 100,
      } as unknown as Record<string, unknown>)
      .eq('id', orderId);

    if (dbUpdateError) {
      logger.error('[executeRefund] DB update failed after refund:', dbUpdateError);
      return { success: false, error: 'Refund processed but failed to update order. Contact support.' };
    }

    revalidatePath('/admin/orders');
    revalidatePath('/admin/reports');
    return { success: true, data: refund };
  } catch (err) {
    // A thrown refund() is NOT proof of no-refund. Verify provider state.
    logger.error('[executeRefund] Razorpay refund threw — verifying provider state:', err);
    try {
      const payment = await razorpay.payments.fetch(order.razorpay_payment_id);
      const amountRefunded = Number(payment.amount_refunded ?? 0);
      // Issue #41: a thrown refund() may have left a `pending` refund behind.
      // Re-read the refund list as well; a pending refund counts as committed
      // and must not be re-submitted by the next sweep.
      const afterState = await listProviderRefunds(razorpay, order.razorpay_payment_id);
      if (!afterState.known) {
        logger.error('[executeRefund] Refund threw and the provider refund list is unreadable — keeping refund_processing.');
        return { success: false, error: 'Refund status unclear — recovery sweep will retry' };
      }
      const settledAfter = settledRefundPaise(amountRefunded, afterState);
      // Compare only the NEW refund, not the lifetime total. A prior partial
      // refund (e.g. 4000 paise) must not make a failed retry look fully paid.
      const newlyRefunded = Math.max(0, settledAfter - settledPaise);
      if (newlyRefunded >= refundAmount) {
        const { error: refundError } = await supabaseAdmin
          .from('orders')
          .update(
            {
              payment_status: 'refunded',
              refund_status: 'refunded',
              refunded_amount: settledAfter / 100,
            } as unknown as Record<string, unknown>,
            { count: 'exact' },
          )
          .eq('id', orderId)
          .in('payment_status', ['refund_processing', 'requires_refund', 'paid']);
        if (!refundError) {
          logger.log(`[executeRefund] Provider recorded the requested ${newlyRefunded} paise for order ${orderId} — recovering.`);
          revalidatePath('/admin/orders');
          revalidatePath('/admin/reports');
          return { success: true, data: { status: 'refunded', amount_refunded: settledAfter } };
        }
        logger.error('[executeRefund] Provider refunded but DB update failed:', refundError);
        return { success: false, error: 'Refund processed but failed to update order. Contact support.' };
      }
      if (newlyRefunded > 0) {
        // The provider accepted less than requested. Keep the row retryable for
        // the remainder; the next resolve subtracts settled + in-flight again.
        const { error: partialFlagError } = await supabaseAdmin
          .from('orders')
          .update(
            { payment_status: 'requires_refund', refunded_amount: settledAfter / 100 } as unknown as Record<string, unknown>,
            { count: 'exact' },
          )
          .eq('id', orderId)
          .in('payment_status', ['refund_processing', 'requires_refund', 'paid']);
        if (partialFlagError) {
          logger.error('[executeRefund] Partial refund recorded but failed to keep retry flag:', partialFlagError);
        }
        logger.warn(`[executeRefund] Provider refunded only ${newlyRefunded} of ${refundAmount} paise for order ${orderId} — keeping requires_refund for the remainder.`);
        return { success: false, error: 'Partial refund recorded — the remaining amount will retry' };
      }
      if (afterState.pendingPaise > 0) {
        // A refund is in flight (ours or an earlier attempt). Keep the claim so
        // the webhook / recovery sweep reconciles it instead of submitting the
        // same money again.
        logger.log(`[executeRefund] Refund for order ${orderId} is pending with the provider — keeping refund_processing.`);
        return { success: false, error: 'Refund is pending with the payment provider' };
      }

      // No fee/tax cap: a thrown gross refund with nothing newly refunded is a
      // transient provider/balance failure, not an unrefundable amount. Live
      // proof (BUG-10 corrected): Razorpay rejected the gross amount while the
      // merchant balance was low, then accepted the last paise once the balance
      // recovered. Keep the row retryable; the next sweep resolves again.
      const { error: flagError } = await supabaseAdmin
        .from('orders')
        .update({ payment_status: 'requires_refund' }, { count: 'exact' })
        .eq('id', orderId)
        .in('payment_status', ['refund_processing']);
      if (flagError) {
        logger.error('[executeRefund] Failed to keep refund claim visible:', flagError);
      }
      return { success: false, error: 'Refund failed' };
    } catch (verifyErr) {
      logger.error('[executeRefund] Verification fetch failed — keeping refund_processing:', verifyErr);
      return { success: false, error: 'Refund status unclear — recovery sweep will retry' };
    }
  }
}
