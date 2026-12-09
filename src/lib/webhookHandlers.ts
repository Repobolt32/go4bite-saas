import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { logger } from "@/lib/logger";
import { toPaise } from "@/lib/billMath";
import { resolveStageRefundAmountPaise } from "@/lib/refundAmount";

export interface RazorpayWebhookEvent {
  entity?: string;
  account_id?: string;
  event: string;
  contains?: string[];
  payload: {
    payment?: {
      entity?: {
        id?: string;
        order_id?: string;
        status?: string;
        amount?: number;
        currency?: string;
        error_description?: string;
        error_code?: string;
      };
    };
    refund?: {
      entity?: {
        id?: string;
        payment_id?: string;
        status?: string;
        amount?: number;
      };
    };
    order?: {
      entity?: {
        id?: string;
        status?: string;
      };
    };
  };
  created_at?: number;
}

export interface RazorpayEventOutcome {
  status: number;
  /** Persisted to the webhook ledger even when the event is acked. */
  ledgerNote?: string;
}

function toOutcome(result: number | RazorpayEventOutcome): RazorpayEventOutcome {
  return typeof result === "number" ? { status: result } : result;
}

export interface ProcessRazorpayEventOptions {
  expectedTenantId?: string | null;
}

export async function processRazorpayEvent(
  event: RazorpayWebhookEvent,
  options?: ProcessRazorpayEventOptions
): Promise<RazorpayEventOutcome> {
  const expectedTenantId = options?.expectedTenantId ?? null;
  switch (event.event) {
    case "payment.captured": {
      const razorpay_order_id = event.payload?.payment?.entity?.order_id;
      const razorpay_payment_id = event.payload?.payment?.entity?.id;

      if (!razorpay_order_id || !razorpay_payment_id) {
        logger.error("[Webhook] payment.captured: missing order_id or payment_id");
        return { status: 400 };
      }

      return toOutcome(await handlePaymentCaptured(razorpay_order_id, razorpay_payment_id, expectedTenantId));
    }

    case "refund.created":
    case "refund.processed":
    case "refund.failed": {
      const refund = event.payload?.refund?.entity;
      if (!refund?.payment_id || !refund.id) {
        logger.error(`[Webhook] ${event.event}: missing payment_id or refund id`);
        return { status: 400 };
      }
      return toOutcome(await handleRefundEvent(event.event, refund.payment_id, refund.id, expectedTenantId));
    }

    case "payment.failed": {
      const razorpay_order_id = event.payload?.payment?.entity?.order_id;
      const razorpay_payment_id = event.payload?.payment?.entity?.id;
      const error_description = event.payload?.payment?.entity?.error_description ?? "Payment failed";

      if (!razorpay_order_id) {
        logger.error("[Webhook] payment.failed: missing order_id");
        return { status: 400 };
      }

      return toOutcome(await handlePaymentFailed(razorpay_order_id, razorpay_payment_id, error_description, expectedTenantId));
    }

    default:
      logger.log(`[Webhook] Unhandled event type: ${event.event} — acknowledged.`);
      return { status: 200 };
  }
}

/** Returns HTTP status the webhook should respond with (200 = ack, 5xx = Razorpay should retry). */
async function handlePaymentCaptured(
  razorpay_order_id: string,
  razorpay_payment_id: string,
  expectedTenantId: string | null = null
): Promise<number | RazorpayEventOutcome> {
  const { data: order, error } = await supabaseAdmin
    .from("orders")
    .select("id, payment_status, order_status, cancelled_by, total_amount, restaurant_id, razorpay_payment_id")
    .eq("razorpay_order_id", razorpay_order_id)
    .single();

  if (error || !order) {
    logger.error(`[Webhook] payment.captured: Order not found for razorpay_order_id=${razorpay_order_id}`);
    return 500;
  }

  if (expectedTenantId && order.restaurant_id !== expectedTenantId) {
    logger.warn(`[Webhook] payment.captured: tenant mismatch for order ${order.id} (expected ${expectedTenantId}, got ${order.restaurant_id ?? 'null'})`);
    return { status: 200, ledgerNote: `tenant mismatch on replay (order ${order.id})` };
  }

  if (order.payment_status === "paid") {
    logger.log(`[Webhook] payment.captured: Order ${order.id} already marked paid — skipping (idempotent).`);
    return 200;
  }

  // A cancellation may already have flagged the row before Razorpay told us the
  // payment id. Persist it now, or the recovery sweep cannot execute the refund.
  if (
    !order.razorpay_payment_id &&
    (order.payment_status === "requires_refund" || order.payment_status === "refund_processing")
  ) {
    const { error: paymentIdError, count: paymentIdCount } = await supabaseAdmin
      .from("orders")
      .update({ razorpay_payment_id }, { count: "exact" })
      .eq("id", order.id)
      // Either flag is still actionable; use .in so a concurrent claim that
      // moves requires_refund -> refund_processing does not drop the id.
      .in("payment_status", ["requires_refund", "refund_processing"])
      // Never overwrite an id another writer already stored.
      .is("razorpay_payment_id", null);

    if (paymentIdError) {
      logger.error(`[Webhook] payment.captured: Failed to persist payment id for order ${order.id}:`, paymentIdError);
      return 500;
    }
    if (paymentIdCount === 0) {
      logger.warn(`[Webhook] payment.captured: payment id write matched 0 rows for order ${order.id} — acknowledged.`);
    }
  }

  // Refund already in motion/completed, or money already flagged for refund
  // (e.g. owner cancelled or a previous mismatch). Retrying cannot make these
  // states safer, so acknowledge instead of forcing an infinite webhook retry.
  if (
    order.payment_status === "refund_processing" ||
    order.payment_status === "refunded" ||
    order.payment_status === "requires_refund"
  ) {
    logger.log(`[Webhook] payment.captured: Order ${order.id} payment is ${order.payment_status} — skipping (idempotent).`);
    return 200;
  }

  // HUNT-012: the event signature proves origin, not capture. Confirm captured
  // status + exact amount with the provider before marking anything paid.
  // (Idempotent early-returns above run first: no provider call for orders
  // already settled.)
  try {
    const { getRazorpayClient } = await import("@/lib/razorpay");
    const rzpClient = await getRazorpayClient(order.restaurant_id ?? null);
    const { verifyProviderCapture } = await import("@/lib/paymentVerify");
    const capture = await verifyProviderCapture(
      rzpClient,
      razorpay_payment_id,
      toPaise((order as { total_amount: number }).total_amount),
    );
    if (!capture.ok) {
      logger.error(`[Webhook] payment.captured: provider check failed for order ${order.id}: ${capture.error}`);
      // Amount mismatch with money captured: flag for manual refund, ack the
      // event (retries cannot fix a mismatch). Unconfirmed/transient states: 500.
      if (capture.error.includes("mismatch")) {
        // Money captured where the DB says none: flag for manual refund. The
        // flag write MUST be verified before acking, or Razorpay stops retrying
        // and the mismatch never lands in the DB.
        const { error: flagError, count: flaggedCount } = await supabaseAdmin
          .from("orders")
          .update({ payment_status: "requires_refund", razorpay_payment_id }, { count: "exact" })
          .eq("id", order.id)
          .in("payment_status", ["pending", "failed"]);
        if (flagError) {
          logger.error(`[Webhook] payment.captured: Failed to flag requires_refund for order ${order.id}:`, flagError);
          return 500;
        }
        if (flaggedCount === 0) {
          // The status moved between the read and the guarded write (typically
          // to paid/refund_processing/refunded/requires_refund). That is a
          // terminal or already-flagged state: retrying cannot change it.
          logger.warn(`[Webhook] payment.captured: requires_refund flag matched 0 rows for order ${order.id} (payment_status=${order.payment_status}) — acknowledged.`);
        }
        return 200;
      }
      return 500;
    }
  } catch (err) {
    logger.error(`[Webhook] payment.captured: provider check unavailable for order ${order.id}:`, err);
    return 500;
  }

  if (order.order_status === "cancelled") {
    // Auto-cancel race: cron cancelled the order before the payment landed.
    // Revive it as confirmed so the customer keeps their food; if revival is
    // refused (e.g. owner already processed a refund), flag for manual refund.
    const paidAt = new Date().toISOString();
    if (order.cancelled_by === "auto") {
      const { data: revived, error: reviveError } = await supabaseAdmin
        .from("orders")
        .update({
          payment_status: "paid",
          order_status: "confirmed",
          razorpay_payment_id,
          paid_at: paidAt,
          cancelled_by: null,
          cancel_reason: null,
        })
        .eq("id", order.id)
        .eq("cancelled_by", "auto")
        .in("payment_status", ["failed", "pending", "requires_refund"])
        .select()
        .single();

      if (reviveError) {
        logger.error(`[Webhook] payment.captured: Revive failed for auto-cancelled order ${order.id}:`, reviveError);
      }

      if (revived) {
        logger.log(`[Webhook] payment.captured: Order ${order.id} was auto-cancelled before payment landed — revived as confirmed.`);
        return 200;
      }
    }

    // Money captured for a cancelled order we cannot revive — flag for refund.
    // This covers owner-cancelled orders too (customer paid after cancellation).
    const { error: refundError, count: refundCount } = await supabaseAdmin
      .from("orders")
      .update({ payment_status: "requires_refund", razorpay_payment_id }, { count: "exact" })
      .eq("id", order.id)
      .in("payment_status", ["failed", "pending", "requires_refund"]);

    if (refundError) {
      logger.error(`[Webhook] payment.captured: Failed to flag requires_refund for order ${order.id}:`, refundError);
      return 500;
    }

    if (refundCount === 0) {
      logger.warn(`[Webhook] payment.captured: requires_refund flag matched 0 rows for cancelled order ${order.id} (payment_status=${order.payment_status}) — acknowledged.`);
      return 200;
    }

    logger.log(`[Webhook] payment.captured: Payment captured for cancelled order ${order.id} — flagged requires_refund.`);
    return 200;
  }

  const { error: updateError, count: updateCount } = await supabaseAdmin
    .from("orders")
    .update(
      {
        payment_status: "paid",
        order_status: "confirmed",
        razorpay_payment_id,
        paid_at: new Date().toISOString(),
      },
      { count: "exact" }
    )
    .eq("id", order.id)
    .in("payment_status", ["pending", "failed"])
    .neq("order_status", "cancelled");

  if (updateError) {
    logger.error(`[Webhook] payment.captured: Failed to update order ${order.id}:`, updateError);
    return 500;
  }

  if (updateCount === 0) {
    const { data: fresh, error: freshError } = await supabaseAdmin
      .from("orders")
      .select("id, payment_status, order_status, razorpay_payment_id")
      .eq("id", order.id)
      .single();

    if (freshError) {
      logger.error(`[Webhook] payment.captured: Re-read failed after 0-row update for order ${order.id}:`, freshError);
      return 500;
    }

    // Cancellation landed after our lookup: the row is still pending/failed but
    // now cancelled. Store both the flag and the payment id so the sweep can act.
    if (fresh && fresh.order_status === "cancelled" &&
        (fresh.payment_status === "pending" || fresh.payment_status === "failed")) {
      const { error: raceFlagError, count: raceFlagCount } = await supabaseAdmin
        .from("orders")
        .update({ payment_status: "requires_refund", razorpay_payment_id }, { count: "exact" })
        .eq("id", order.id)
        .eq("order_status", "cancelled")
        .in("payment_status", ["pending", "failed"]);

      if (raceFlagError) {
        logger.error(`[Webhook] payment.captured: Failed to flag requires_refund after lost race for order ${order.id}:`, raceFlagError);
        return 500;
      }
      if (raceFlagCount === 0) {
        logger.warn(`[Webhook] payment.captured: requires_refund race write matched 0 rows for order ${order.id} — acknowledged.`);
      }
      return 200;
    }

    // The cancellation path already flagged the row but did not have the id.
    if (fresh &&
        (fresh.payment_status === "requires_refund" || fresh.payment_status === "refund_processing") &&
        !fresh.razorpay_payment_id) {
      const { error: paymentIdError } = await supabaseAdmin
        .from("orders")
        .update({ razorpay_payment_id }, { count: "exact" })
        .eq("id", order.id)
        // A concurrent claim may have moved requires_refund -> refund_processing.
        .in("payment_status", ["requires_refund", "refund_processing"])
        .is("razorpay_payment_id", null);

      if (paymentIdError) {
        logger.error(`[Webhook] payment.captured: Failed to persist payment id after lost race for order ${order.id}:`, paymentIdError);
        return 500;
      }
      logger.log(`[Webhook] payment.captured: Stored payment id for already-flagged order ${order.id}.`);
      return 200;
    }

    // Genuinely terminal / already handled: acking stops Razorpay's retry loop.
    logger.warn(`[Webhook] payment.captured: Update matched 0 rows for order ${order.id} (payment_status=${fresh?.payment_status ?? order.payment_status}, order_status=${fresh?.order_status ?? order.order_status}) — acknowledged.`);
    return 200;
  }

  logger.log(`[Webhook] payment.captured: Order ${order.id} marked as paid.`);
  return 200;
}

async function handlePaymentFailed(
  razorpay_order_id: string,
  razorpay_payment_id: string | undefined,
  error_description: string,
  expectedTenantId: string | null = null
): Promise<number | RazorpayEventOutcome> {
  const { data: order, error } = await supabaseAdmin
    .from("orders")
    .select("id, payment_status, restaurant_id")
    .eq("razorpay_order_id", razorpay_order_id)
    .single();

  if (error && (error as { code?: string }).code !== "PGRST116") {
    logger.error(
      `[Webhook] payment.failed: order lookup failed for razorpay_order_id=${razorpay_order_id}`,
      error
    );
    return 500;
  }

  if (!order) {
    // Payment never reached an order we own: Razorpay retrying cannot change
    // that, so ack and record why in the ledger instead of retrying forever.
    logger.error(`[Webhook] payment.failed: Order not found for razorpay_order_id=${razorpay_order_id} — acknowledged.`);
    return {
      status: 200,
      ledgerNote: `payment.failed: no order for razorpay_order_id=${razorpay_order_id} (payment=${razorpay_payment_id ?? "unknown"})`,
    };
  }

  if (expectedTenantId && order.restaurant_id !== expectedTenantId) {
    logger.warn(`[Webhook] payment.failed: tenant mismatch for order ${order.id}`);
    return { status: 200, ledgerNote: `tenant mismatch on replay (order ${order.id})` };
  }

  // Only mark failed if not already paid (idempotent — don't overwrite a successful payment)
  if (
    order.payment_status === "paid" ||
    order.payment_status === "refunded" ||
    order.payment_status === "refund_processing" ||
    order.payment_status === "requires_refund"
  ) {
    logger.log(`[Webhook] payment.failed: Order ${order.id} payment is ${order.payment_status} — ignoring failure event.`);
    return 200;
  }

  const { error: updateError, count: updateCount } = await supabaseAdmin
    .from("orders")
    .update(
      {
        payment_status: "failed",
        ...(razorpay_payment_id && { razorpay_payment_id }),
      },
      { count: "exact" }
    )
    .eq("id", order.id)
    .in("payment_status", ["pending", "failed"])
    .neq("order_status", "cancelled");

  if (updateError) {
    logger.error(`[Webhook] payment.failed: Failed to update order ${order.id}:`, updateError);
    return 500;
  }

  if (updateCount === 0) {
    // Guard rejected because the order is already settled/refunded/cancelled.
    // Retrying the failure event cannot change that state.
    logger.warn(`[Webhook] payment.failed: Update matched 0 rows for order ${order.id} (payment_status=${order.payment_status}) — acknowledged.`);
    return 200;
  }

  logger.log(`[Webhook] payment.failed: Order ${order.id} marked as failed. Reason: ${error_description}`);
  return 200;
}

/** HUNT-015b: reconcile provider refund events to the DB order.
 *
 * BUG-B: a refund.processed event proves ONE refund landed, not that the
 * customer's entitlement is paid. The provider payment is re-fetched for the
 * authoritative lifetime `amount_refunded`, which is compared against the
 * order's entitlement (resolveStageRefundAmountPaise) before anything is closed.
 */
async function handleRefundEvent(
  event: string,
  razorpay_payment_id: string,
  refund_id: string,
  expectedTenantId: string | null = null
): Promise<number | RazorpayEventOutcome> {
  const { data: order, error } = await supabaseAdmin
    .from("orders")
    .select("id, payment_status, cancellation_refund_amount, cancellation_stage, cancelled_by, payment_method, restaurant_id")
    .eq("razorpay_payment_id", razorpay_payment_id)
    .single();

  if (error && (error as { code?: string }).code !== "PGRST116") {
    logger.error(`[Webhook] ${event}: order lookup failed for payment ${razorpay_payment_id}`, error);
    return 500;
  }

  if (!order) {
    // Untraceable provider refund (HUNT-013 orphan): log loudly, ack so the
    // event is not retried forever; the ledger keeps the reason and the
    // reconcile cron surfaces it.
    logger.error(`[Webhook] ${event}: no DB order for payment ${razorpay_payment_id} (refund ${refund_id})`);
    return {
      status: 200,
      ledgerNote: `orphan refund: no order for payment ${razorpay_payment_id} (${event}, refund ${refund_id})`,
    };
  }

  if (expectedTenantId && order.restaurant_id !== expectedTenantId) {
    logger.warn(`[Webhook] ${event}: tenant mismatch for order ${order.id}`);
    return { status: 200, ledgerNote: `tenant mismatch on replay (order ${order.id})` };
  }

  if (event === "refund.processed") {
    // Provider state is authoritative: fetch the payment for the lifetime
    // amount_refunded (same pattern as handlePaymentCaptured).
    let amountRefundedPaise = 0;
    let paymentAmountPaise = 0;
    let providerFeePaise = 0;
    try {
      const { getRazorpayClient } = await import("@/lib/razorpay");
      const rzpClient = await getRazorpayClient(order.restaurant_id ?? null);
      const providerPayment = await rzpClient.payments.fetch(razorpay_payment_id);
      amountRefundedPaise = Number(providerPayment.amount_refunded ?? 0);
      paymentAmountPaise = Number(providerPayment.amount);
      const rawFee = Number((providerPayment as { fee?: number | null }).fee ?? 0);
      providerFeePaise = Number.isFinite(rawFee) && rawFee > 0 ? Math.round(rawFee) : 0;
    } catch (err) {
      // Fail closed: returning 500 makes Razorpay retry and the event ledger
      // records the failure, instead of closing a partially-refunded order.
      logger.error(`[Webhook] refund.processed: provider fetch failed for order ${order.id} (refund ${refund_id}):`, err);
      return 500;
    }
    if (!Number.isFinite(amountRefundedPaise) || !Number.isFinite(paymentAmountPaise)) {
      logger.error(`[Webhook] refund.processed: non-numeric provider amounts for order ${order.id} (refund ${refund_id}) — retrying later.`);
      return 500;
    }

    const entitlementPaise = resolveStageRefundAmountPaise({
      storedRefundRupees: order.cancellation_refund_amount,
      paymentAmountPaise: Math.max(0, Math.round(paymentAmountPaise)),
      alreadyRefundedPaise: 0,
      cancellationStage: (order as { cancellation_stage?: number | null }).cancellation_stage ?? null,
      cancelledBy: (order as { cancelled_by?: string | null }).cancelled_by ?? null,
      paymentMethod: (order as { payment_method?: string | null }).payment_method ?? null,
      providerFeePaise,
    });

    if (amountRefundedPaise > 0 && amountRefundedPaise >= entitlementPaise) {
      // Fully refunded: guarded close with a count check.
      const { error: updateError, count: updateCount } = await supabaseAdmin
        .from("orders")
        .update(
          {
            payment_status: "refunded",
            refund_status: "refunded",
            refunded_amount: amountRefundedPaise / 100,
          } as unknown as Record<string, unknown>,
          { count: "exact" }
        )
        .eq("id", order.id)
        .in("payment_status", ["refund_processing", "requires_refund", "paid"]);
      if (updateError) {
        logger.error(`[Webhook] refund.processed: DB update failed for order ${order.id}:`, updateError);
        return 500;
      }
      if (updateCount === 0) {
        logger.warn(`[Webhook] refund.processed: full-refund close matched 0 rows for order ${order.id} (payment_status=${order.payment_status}) — acknowledged.`);
        return 200;
      }
      logger.log(`[Webhook] refund.processed: Order ${order.id} closed refunded (provider ${amountRefundedPaise}p >= ${entitlementPaise}p entitlement, refund ${refund_id}).`);
      return 200;
    }

    if (order.payment_status === "paid") {
      // A partial refund on an active paid order is an intentional split (P5);
      // rewriting its status would fight the payment flow. Leave untouched.
      logger.warn(`[Webhook] refund.processed: partial refund (${amountRefundedPaise}p vs ${entitlementPaise}p entitlement) on active order ${order.id} — left untouched (refund ${refund_id}).`);
      return 200;
    }

    // Partial on refund_processing/requires_refund: record what landed and
    // keep the row retryable so the recovery sweep tops up the remainder.
    const { error: partialError, count: partialCount } = await supabaseAdmin
      .from("orders")
      .update(
        {
          payment_status: "requires_refund",
          refunded_amount: amountRefundedPaise / 100,
        } as unknown as Record<string, unknown>,
        { count: "exact" }
      )
      .eq("id", order.id)
      .in("payment_status", ["refund_processing", "requires_refund"]);
    if (partialError) {
      logger.error(`[Webhook] refund.processed: partial-state update failed for order ${order.id}:`, partialError);
      return 500;
    }
    if (partialCount === 0) {
      logger.warn(`[Webhook] refund.processed: partial-refund write matched 0 rows for order ${order.id} (payment_status=${order.payment_status}) — acknowledged.`);
      return 200;
    }
    logger.log(`[Webhook] refund.processed: Order ${order.id} kept requires_refund — ${amountRefundedPaise}p landed of ${entitlementPaise}p entitlement (refund ${refund_id}).`);
    return 200;
  }

  if (event === "refund.failed") {
    // Money may still be captured: never revert to paid, flag for retry/review.
    const { error: updateError, count: updateCount } = await supabaseAdmin
      .from("orders")
      .update({ payment_status: "requires_refund" }, { count: "exact" })
      .eq("id", order.id)
      .in("payment_status", ["refund_processing", "requires_refund"]);
    if (updateError) {
      logger.error(`[Webhook] refund.failed: DB update failed for order ${order.id}:`, updateError);
      return 500;
    }
    if (updateCount === 0) {
      logger.warn(`[Webhook] refund.failed: flag matched 0 rows for order ${order.id} (payment_status=${order.payment_status}) — nothing reopenable, acknowledged (refund ${refund_id}).`);
      return 200;
    }
    logger.log(`[Webhook] refund.failed: Order ${order.id} flagged requires_refund (refund ${refund_id}).`);
    return 200;
  }

  // refund.created: a refund is in motion — record it if the order was paid.
  const { error: updateError, count: updateCount } = await supabaseAdmin
    .from("orders")
    .update({ payment_status: "refund_processing" }, { count: "exact" })
    .eq("id", order.id)
    .in("payment_status", ["paid", "requires_refund"]);
  if (updateError) {
    logger.error(`[Webhook] refund.created: DB update failed for order ${order.id}:`, updateError);
    return 500;
  }
  if (updateCount === 0) {
    logger.warn(`[Webhook] refund.created: guard matched 0 rows for order ${order.id} (payment_status=${order.payment_status}) — acknowledged (refund ${refund_id}).`);
    return 200;
  }
  logger.log(`[Webhook] refund.created: Order ${order.id} marked refund_processing (refund ${refund_id}).`);
  return 200;
}
