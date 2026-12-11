import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { logger } from '@/lib/logger';
import { loadRazorpayClient } from '@/lib/refundExecution';
import { resolveRefundAmountPaise } from '@/lib/refundAmount';
import {
  listProviderRefunds,
  settledRefundPaise,
} from '@/lib/refundReconciliation';

/** Orders flagged requires_refund younger than this are left for the owner UI to act on. */
const REQUIRES_REFUND_GRACE_MINUTES = 30;

function isVerifiedWrite(res: { error: { message?: string } | null; count?: number | null }): boolean {
  return !res.error && (res.count ?? 0) > 0;
}

/**
 * HUNT-015a: session-free core so a secret-guarded cron route
 * (`/api/cron/recover-refunds`) can sweep production without an admin cookie.
 * Lives outside `'use server'` so it is never invocable as a server action.
 */
export async function runRefundRecovery(): Promise<{ success: boolean; error?: string; recovered?: number; reverted?: number; autoRefunded?: number; held?: number; failed?: number }> {
  const { data: stuckOrders, error: fetchError } = await supabaseAdmin
    .from('orders')
    .select('id, razorpay_payment_id, total_amount, restaurant_id, order_status, delivered_at, cancellation_refund_amount, cancellation_stage, rider_id')
    .eq('payment_status', 'refund_processing');

  if (fetchError) return { success: false, error: fetchError.message };

  let recovered = 0;
  let reverted = 0;
  let held = 0;
  let failed = 0;

  // No deployment-wide credential gate: each order resolves its own tenant's
  // provider client below. A per-tenant-only deployment must still sweep.

  for (const order of stuckOrders ?? []) {
    if (!order.razorpay_payment_id) {
      // P11: a cancelled order must never be restored to paid. With no
      // provider payment there is nothing to refund, so keep it flagged for
      // the owner instead of silently closing the money story.
      if (order.order_status === 'cancelled') {
        const heldRes = await supabaseAdmin
          .from('orders')
          .update({ payment_status: 'requires_refund' }, { count: 'exact' })
          .eq('id', order.id);
        if (isVerifiedWrite(heldRes)) held++;
        else failed++;
      } else {
        const revertedRes = await supabaseAdmin
          .from('orders')
          .update({ payment_status: 'paid' }, { count: 'exact' })
          .eq('id', order.id);
        if (isVerifiedWrite(revertedRes)) reverted++;
        else failed++;
      }
      continue;
    }
    const razorpay = await loadRazorpayClient(order.restaurant_id ?? null);
    if (!razorpay) {
      logger.error(`[recoverStuckRefunds] skipping order ${order.id}: tenant unresolvable`);
      continue;
    }

    try {
      const payment = await razorpay.payments.fetch(order.razorpay_payment_id);
      // BUG-3: entitlement-aware close-out. A partial provider refund must not
      // be marked fully refunded (P5) — compare `amount_refunded` against the
      // stored entitlement (full residual for legacy rows). A remainder keeps
      // the row retryable so the stale sweep tops it up via
      // `resolveRefundAmountPaise` subtraction.
      const amountRefundedPaise = Number(payment.amount_refunded ?? 0);
      const paymentAmountPaise = Number(payment.amount);
      const entitlementPaise = resolveRefundAmountPaise({
        storedRefundRupees: order.cancellation_refund_amount,
        paymentAmountPaise: Number.isFinite(paymentAmountPaise) ? paymentAmountPaise : 0,
        alreadyRefundedPaise: 0,
      });
      if (amountRefundedPaise > 0 && amountRefundedPaise >= entitlementPaise) {
        const recoveredRes = await supabaseAdmin
          .from('orders')
          .update(
            {
              payment_status: 'refunded',
              refund_status: 'refunded',
              refunded_amount: Number(amountRefundedPaise) / 100,
            } as unknown as Record<string, unknown>,
            { count: 'exact' },
          )
          .eq('id', order.id);
        if (isVerifiedWrite(recoveredRes)) recovered++;
        else failed++;
      } else {
        // Issue #41: `amount_refunded` excludes refunds still `pending`. Reconcile
        // the provider's refund list before releasing the claim — releasing a row
        // whose refund is in flight is what let the next sweep refund it twice.
        const refundState = await listProviderRefunds(razorpay, order.razorpay_payment_id);
        if (!refundState.known) {
          // Provider state unknown — keep refund_processing for the next sweep.
          logger.error(`[recoverStuckRefunds] Refund list unreadable for order ${order.id} — keeping refund_processing.`);
          continue;
        }
        const settledPaise = settledRefundPaise(amountRefundedPaise, refundState);
        if (settledPaise > 0 && settledPaise >= entitlementPaise) {
          const settledRes = await supabaseAdmin
            .from('orders')
            .update(
              {
                payment_status: 'refunded',
                refund_status: 'refunded',
                refunded_amount: settledPaise / 100,
              } as unknown as Record<string, unknown>,
              { count: 'exact' },
            )
            .eq('id', order.id);
          if (isVerifiedWrite(settledRes)) recovered++;
          else failed++;
          continue;
        }
        if (refundState.pendingPaise > 0) {
          // Money is in flight. Do not release (that re-queues a refund) and do
          // not close (the provider has not confirmed). Await the webhook/sweep.
          logger.log(
            `[recoverStuckRefunds] Order ${order.id} has ${refundState.pendingPaise}p refund in flight — keeping refund_processing.`,
          );
          continue;
        }
        if (order.order_status === 'cancelled') {
          // The claim was made but no money moved yet (or only part of it).
          // Re-queue for the stale sweep instead of resurrecting a cancelled
          // order as paid.
          const heldRes2 = await supabaseAdmin
            .from('orders')
            .update({ payment_status: 'requires_refund' }, { count: 'exact' })
            .eq('id', order.id);
          if (isVerifiedWrite(heldRes2)) held++;
          else failed++;
        } else {
          const revertedRes2 = await supabaseAdmin
            .from('orders')
            .update({ payment_status: 'paid' }, { count: 'exact' })
            .eq('id', order.id);
          if (isVerifiedWrite(revertedRes2)) reverted++;
          else failed++;
        }
      }
    } catch (err) {
      // HUNT-014: provider unreachable is NOT proof of no-refund. Keep
      // refund_processing so the next sweep retries — never revert to paid,
      // which would silently drop a refund that may already exist.
      logger.error(`[recoverStuckRefunds] Provider fetch failed for order ${order.id} — keeping refund_processing:`, err);
    }
  }

  // Sweep stale requires_refund orders: money is captured but the order was
  // cancelled (or a revive was refused) and no one has refunded yet. After the
  // grace window, auto-initiate the Razorpay refund so the money doesn't sit.
  let autoRefunded = 0;
  const graceCutoff = new Date(Date.now() - REQUIRES_REFUND_GRACE_MINUTES * 60 * 1000).toISOString();

  const { data: staleFlagged, error: staleError } = await supabaseAdmin
    .from('orders')
    .select('id, razorpay_payment_id, total_amount, restaurant_id, order_status, delivered_at, cancellation_refund_amount, cancellation_stage, rider_id')
    .eq('payment_status', 'requires_refund')
    .lt('updated_at', graceCutoff);

  if (staleError) {
    logger.error('[recoverStuckRefunds] Stale requires_refund select failed:', staleError);
    return { success: false, error: staleError.message, recovered, reverted, autoRefunded, held, failed };
  }
  if (staleFlagged && staleFlagged.length > 0) {
    for (const order of staleFlagged) {
      // P4: never auto-refund a delivered (or otherwise non-cancelled) order.
      // Those require manual review; only cancelled, undelivered orders are
      // safe to refund automatically.
      if (order.order_status !== 'cancelled' || order.delivered_at) {
        logger.warn(`[recoverStuckRefunds] leaving ${order.id} flagged: order is ${order.order_status} (delivered_at=${order.delivered_at ?? 'null'})`);
        held++;
        continue;
      }
      if (
        (order as { cancellation_stage?: number | null }).cancellation_stage === 3 &&
        (order as { rider_id?: string | null }).rider_id
      ) {
        const { data: returnRow, error: returnErr } = await supabaseAdmin
          .from('order_returns')
          .select('status')
          .eq('order_id', order.id)
          .maybeSingle();
        const returnStatus = (returnRow as { status?: string | null } | null)?.status;
        if (returnErr || (returnStatus !== 'returned' && returnStatus !== 'force_closed')) {
          held++;
          continue;
        }
      }
      if (!order.razorpay_payment_id) continue;
      const razorpay = await loadRazorpayClient(order.restaurant_id ?? null);
      if (!razorpay) {
        logger.error(`[recoverStuckRefunds] skipping stale order ${order.id}: tenant unresolvable`);
        continue;
      }

      // Atomic claim: first writer flips requires_refund -> refund_processing
      // and owns the refund; losers see 0 rows and skip (no double-refund).
      const { data: claimed, error: claimError } = await supabaseAdmin
        .from('orders')
        .update({ payment_status: 'refund_processing' })
        .eq('id', order.id)
        .eq('payment_status', 'requires_refund')
        .select()
        .single();

      if (claimError || !claimed || (Array.isArray(claimed) && claimed.length === 0)) continue;

      // Hoist these so the catch block can read them for post-failure provider verify (F2).
      let alreadyRefundedPaise = 0;
      let settledBeforePaise = 0;
      let pendingBeforePaise = 0;
      let refundAmount = 0;

      try {
        const payment = await razorpay.payments.fetch(order.razorpay_payment_id);
        const paymentAmountPaise = Number(payment.amount);
        alreadyRefundedPaise = Number(payment.amount_refunded ?? 0);
        if (
          !Number.isFinite(paymentAmountPaise) ||
          paymentAmountPaise <= 0 ||
          !Number.isFinite(alreadyRefundedPaise)
        ) {
          throw new Error('Invalid captured amount from Razorpay');
        }

        // Issue #41: read the refund list before retrying. Pending refunds are
        // committed money that `amount_refunded` does not report yet.
        const refundState = await listProviderRefunds(razorpay, order.razorpay_payment_id);
        if (!refundState.known) {
          logger.error(
            `[recoverStuckRefunds] Refund list unreadable for order ${order.id} — keeping refund_processing.`,
          );
          continue;
        }
        settledBeforePaise = settledRefundPaise(alreadyRefundedPaise, refundState);
        pendingBeforePaise = refundState.pendingPaise;
        const committedBeforePaise = settledBeforePaise + pendingBeforePaise;

        refundAmount = resolveRefundAmountPaise({
          storedRefundRupees: order.cancellation_refund_amount,
          paymentAmountPaise,
          alreadyRefundedPaise: committedBeforePaise,
        });

        if (refundAmount <= 0) {
          if (pendingBeforePaise > 0) {
            // The entitlement is covered by money already in flight — never
            // submit it again; the next sweep closes once it settles.
            logger.log(
              `[recoverStuckRefunds] Order ${order.id} already has ${pendingBeforePaise}p in flight — keeping refund_processing.`,
            );
            continue;
          }
          // The entitlement is already fully refunded (or there is no residual).
          const autoRes = await supabaseAdmin
            .from('orders')
            .update(
              {
                payment_status: 'refunded',
                refund_status: 'refunded',
                refunded_amount: Number(settledBeforePaise) / 100,
              } as unknown as Record<string, unknown>,
              { count: 'exact' },
            )
            .eq('id', order.id);
          if (isVerifiedWrite(autoRes)) autoRefunded++;
          else failed++;
          continue;
        }

        const refundReceipt = await razorpay.payments.refund(order.razorpay_payment_id, {
          amount: refundAmount,
          speed: 'normal',
        });

        // BUG-A: only a 'processed' receipt may close the order, and only when
        // no other refund for this payment is still in flight. A pending
        // receipt keeps refund_processing so the next sweep (or the refund
        // webhook) closes it after re-reading the provider.
        if (refundReceipt.status === 'processed' && pendingBeforePaise === 0) {
          const autoRes2 = await supabaseAdmin
            .from('orders')
            .update(
              {
                payment_status: 'refunded',
                refund_status: 'refunded',
                refunded_amount: Number(settledBeforePaise + refundAmount) / 100,
              } as unknown as Record<string, unknown>,
              { count: 'exact' },
            )
            .eq('id', order.id);
          if (isVerifiedWrite(autoRes2)) autoRefunded++;
          else failed++;
        } else {
          logger.log(
            `[recoverStuckRefunds] Refund for order ${order.id} submitted (provider status '${refundReceipt.status}', ${pendingBeforePaise}p already in flight) — left in refund_processing; next sweep re-reads the provider.`,
          );
        }
      } catch (err) {
        // F2/BUG-2: Razorpay unreachable OR the call succeeded but the response
        // was lost. A thrown refund() is NOT proof of no-refund — verify
        // provider state before rolling back (same pattern as executeRefund
        // L146-196). Rolling back without checking risks a double-refund on
        // the next sweep when Razorpay delayed the ack but the money moved.
        logger.error(`[recoverStuckRefunds] Auto-refund call threw for order ${order.id}:`, err);
        if (refundAmount <= 0) {
          // BUG-2: the first fetch failed before an amount was resolved, so
          // `refundAmount` is an un-hoisted 0 — provider state is unknown and
          // a verify of `0 >= 0` would falsely confirm. Keep refund_processing
          // so the next sweep re-fetches and reconciles (HUNT-014).
          logger.error(`[recoverStuckRefunds] No resolved refund amount for order ${order.id} (initial fetch failed) — keeping refund_processing for the next sweep.`);
          continue;
        }
        let resolvedByProvider = false;
        let verifySucceeded = false;
        let topUpInFlight = false;
        let claimInFlight = false;
        try {
          const verifyPayment = await razorpay.payments.fetch(order.razorpay_payment_id);
          // Issue #41: a thrown refund may have created a pending refund. Read
          // the refund list too; only settled money may close the order, and an
          // in-flight refund must block both the top-up and the rollback.
          const verifyState = await listProviderRefunds(razorpay, order.razorpay_payment_id);
          if (!verifyState.known) {
            throw new Error('Provider refund list unreadable');
          }
          verifySucceeded = true;
          const settledAfter = settledRefundPaise(
            Number(verifyPayment.amount_refunded ?? 0),
            verifyState,
          );
          const newlyRefunded = Math.max(0, settledAfter - settledBeforePaise);
          if (newlyRefunded >= refundAmount && verifyState.pendingPaise === 0) {
            // Provider accepted the refund despite the thrown error — close it.
            const closeRes = await supabaseAdmin
              .from('orders')
              .update(
                {
                  payment_status: 'refunded',
                  refund_status: 'refunded',
                  refunded_amount: settledAfter / 100,
                } as unknown as Record<string, unknown>,
                { count: 'exact' },
              )
              .eq('id', order.id);
            if (isVerifiedWrite(closeRes)) {
              logger.log(`[recoverStuckRefunds] Provider confirmed ${newlyRefunded} paise refunded for order ${order.id} — marking refunded.`);
              autoRefunded++;
              resolvedByProvider = true;
            } else {
              logger.error(`[recoverStuckRefunds] Provider confirmed refund but DB update failed for order ${order.id}.`);
            }
          } else if (verifyState.pendingPaise > 0) {
            // The refund (or part of the entitlement) is still moving. Keep the
            // claim; submitting again or releasing would risk a double refund.
            claimInFlight = true;
            logger.log(
              `[recoverStuckRefunds] Order ${order.id} has ${verifyState.pendingPaise}p refund in flight after a thrown call — keeping refund_processing.`,
            );
          } else {
            // A failed gross refund is NOT proof that the amount is
            // unrefundable (BUG-10 corrected): Razorpay rejected the gross
            // amount while the merchant balance was low, then accepted the last
            // paise once the balance recovered. Fees are not a refund cap, so
            // keep the row retryable. Only an external/partial refund landing
            // between fetch and failure leaves a legitimately smaller residual:
            // refund it and close once the provider has paid the entitlement.
            const amountRefundedTotal = settledAfter;
            const providerRemaining = Math.max(0, Math.round(Number(verifyPayment.amount)) - amountRefundedTotal);
            if (refundAmount > providerRemaining) {
              let closed = providerRemaining <= 0;
              if (!closed) {
                try {
                  const topUpReceipt = await razorpay.payments.refund(order.razorpay_payment_id, {
                    amount: providerRemaining,
                    speed: 'normal',
                  });
                  // BUG-A: only a 'processed' receipt closes. A pending top-up
                  // keeps refund_processing so the next sweep re-reads
                  // amount_refunded instead of releasing/duplicating the claim.
                  closed = topUpReceipt.status === 'processed';
                  topUpInFlight = !closed;
                } catch (topUpErr) {
                  // Next sweep re-reads the provider, so a lost top-up response
                  // self-heals instead of double-refunding.
                  logger.error(`[recoverStuckRefunds] Residual top-up refund failed for order ${order.id}:`, topUpErr);
                }
              }
              if (closed) {
                const alreadyCoveredPaise = Math.max(0, refundAmount - providerRemaining);
                const closeRes = await supabaseAdmin
                  .from('orders')
                  .update(
                    {
                      payment_status: 'refunded',
                      refund_status: 'refunded',
                      refunded_amount: Number(settledAfter + providerRemaining) / 100,
                    } as unknown as Record<string, unknown>,
                    { count: 'exact' },
                  )
                  .eq('id', order.id);
                if (isVerifiedWrite(closeRes)) {
                  logger.warn(
                    `[recoverStuckRefunds] order ${order.id}: refund closed — refunded the ${providerRemaining}p provider residual; ${alreadyCoveredPaise}p had already been refunded by the provider.`,
                  );
                  autoRefunded++;
                  resolvedByProvider = true;
                } else {
                  logger.error(`[recoverStuckRefunds] Residual close-out DB update failed for order ${order.id}.`);
                }
              }
            }
          }
        } catch (verifyErr) {
          // BUG-9: verify fetch failed — provider state unknown. Keep
          // refund_processing until next sweep; do not roll back.
          logger.error(`[recoverStuckRefunds] Verify fetch failed for order ${order.id} — keeping refund_processing:`, verifyErr);
        }
        // BUG-A: never release the claim while a top-up refund is in flight
        // (receipt received but not yet 'processed') — the provider is still
        // moving money, so refund_processing stands for the next sweep.
        if (!resolvedByProvider && verifySucceeded && !topUpInFlight && !claimInFlight) {
          // Verify SUCCEEDED and confirmed the refund did not land — release
          // the claim so the next sweep retries the remainder.
          const rollbackRes = await supabaseAdmin
            .from('orders')
            .update({ payment_status: 'requires_refund' }, { count: 'exact' })
            .eq('id', order.id);
          if (!isVerifiedWrite(rollbackRes)) failed++;
        }
      }

    }
  }

  return { success: true, recovered, reverted, autoRefunded, held, failed };
}
