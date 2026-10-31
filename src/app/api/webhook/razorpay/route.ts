import { NextRequest, NextResponse } from "next/server";
import Razorpay from "razorpay";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { rateLimit } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";
import { logger } from "@/lib/logger";
import { getDeploymentTenantId, resolveRazorpayCredentials } from "@/lib/razorpayCredentials";
import { claimWebhookEvent } from "@/lib/webhookEventLedger";
import { toPaise } from "@/lib/billMath";

export async function POST(req: NextRequest) {
  try {
    // Rate limit by trusted IP (BUG-008: shared helper, forged-header immune)
    const ip = getClientIp(req.headers);
    const maxLimit = ip === 'untrusted' ? 120 : 30;
    const limitResult = rateLimit(`webhook_razorpay_${ip}`, maxLimit);
    if (!limitResult.allowed) {
      logger.warn(`[Webhook] Rate limit exceeded for IP: ${ip}`);
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    }

    const body = await req.text();
    const signature = req.headers.get("x-razorpay-signature");
    let webhookSecret: string;
    try {
      webhookSecret = (
        await resolveRazorpayCredentials(await getDeploymentTenantId())
      ).webhookSecret;
    } catch (err) {
      logger.error('[Webhook] tenant/credential resolution failed:', err);
      return NextResponse.json(
        { error: 'Webhook configuration unavailable — check the restaurant tenant and Razorpay credentials.' },
        { status: 503 }
      );
    }
    if (!webhookSecret) {
      logger.error('[Webhook] RAZORPAY_WEBHOOK_SECRET is not configured');
      return NextResponse.json(
        { error: 'Webhook secret not configured — set RAZORPAY_WEBHOOK_SECRET or save it in Payment settings.' },
        { status: 503 }
      );
    }

    if (!signature) {
      return NextResponse.json({ error: "Missing x-razorpay-signature header" }, { status: 400 });
    }

    // 1. Verify signature using SDK utility (Context7: validateWebhookSignature is the correct method)
    const isValid = Razorpay.validateWebhookSignature(body, signature, webhookSecret);
    if (!isValid) {
      logger.warn("[Webhook] Invalid signature detected");
      return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
    }

    let event: RazorpayWebhookEvent;
    try {
      event = JSON.parse(body) as RazorpayWebhookEvent;
    } catch {
      logger.error("[Webhook] Malformed JSON payload");
      return NextResponse.json({ error: "Malformed JSON" }, { status: 400 });
    }
    logger.log(`[Webhook] Received event: ${event.event}`);

    // Replay/flood guard: Razorpay sends a stable x-razorpay-event-id per
    // delivery. Claim it atomically before touching money/orders. A duplicate
    // is acked without reapplying; an unavailable ledger fails closed so the
    // provider retries rather than silently double-applying.
    const eventId = req.headers.get("x-razorpay-event-id");
    if (!eventId) {
      logger.warn(`[Webhook] Missing x-razorpay-event-id for ${event.event} — rejecting replayable event`);
      return NextResponse.json({ error: "Missing x-razorpay-event-id header" }, { status: 400 });
    }
    const claim = await claimWebhookEvent(eventId, event.event);
    if (claim === "duplicate") {
      logger.log(`[Webhook] Duplicate event ${eventId} (${event.event}) — acknowledged without reprocessing.`);
      return NextResponse.json({ received: true, duplicate: true });
    }
    if (claim === "unavailable") {
      return NextResponse.json({ error: "Webhook ledger unavailable" }, { status: 500 });
    }

    // 2. Route to the correct event handler
    switch (event.event) {
      case "payment.captured": {
        // Context7: payment.captured fires when payment is captured (auto or manual)
        const razorpay_order_id = event.payload.payment?.entity?.order_id;
        const razorpay_payment_id = event.payload.payment?.entity?.id;

        if (!razorpay_order_id || !razorpay_payment_id) {
          logger.error("[Webhook] payment.captured: missing order_id or payment_id");
          return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
        }

        const handlerStatus = await handlePaymentCaptured(razorpay_order_id, razorpay_payment_id);
        if (handlerStatus !== 200) {
          return NextResponse.json({ error: "Webhook processing failed" }, { status: handlerStatus });
        }
        break;
      }

      case "refund.created":
      case "refund.processed":
      case "refund.failed": {
        // HUNT-015b: reconcile provider refund state to the DB order.
        const refund = event.payload.refund?.entity;
        if (!refund?.payment_id) {
          logger.error(`[Webhook] ${event.event}: missing payment_id`);
          return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
        }
        const handlerStatus = await handleRefundEvent(event.event, refund.payment_id, refund.id);
        if (handlerStatus !== 200) {
          return NextResponse.json({ error: "Webhook processing failed" }, { status: handlerStatus });
        }
        break;
      }

      case "payment.failed": {
        // Context7: payment.failed fires when a payment attempt fails
        const razorpay_order_id = event.payload.payment?.entity?.order_id;
        const razorpay_payment_id = event.payload.payment?.entity?.id;
        const error_description = event.payload.payment?.entity?.error_description ?? "Payment failed";

        if (!razorpay_order_id) {
          logger.error("[Webhook] payment.failed: missing order_id");
          return NextResponse.json({ error: "Invalid payload" }, { status: 400 });
        }

        const handlerStatus = await handlePaymentFailed(razorpay_order_id, razorpay_payment_id, error_description);
        if (handlerStatus !== 200) {
          return NextResponse.json({ error: "Webhook processing failed" }, { status: handlerStatus });
        }
        break;
      }

      default:
        logger.log(`[Webhook] Unhandled event type: ${event.event} — acknowledged.`);
    }

    return NextResponse.json({ received: true });
  } catch (err) {
    logger.error("[Webhook] Internal error:", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

// --- Handlers ---

/** Returns HTTP status the webhook should respond with (200 = ack, 5xx = Razorpay should retry). */
async function handlePaymentCaptured(razorpay_order_id: string, razorpay_payment_id: string): Promise<number> {
  const { data: order, error } = await supabaseAdmin
    .from("orders")
    .select("id, payment_status, order_status, cancelled_by, total_amount, restaurant_id, razorpay_payment_id")
    .eq("razorpay_order_id", razorpay_order_id)
    .single();

  if (error || !order) {
    logger.error(`[Webhook] payment.captured: Order not found for razorpay_order_id=${razorpay_order_id}`);
    return 500;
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
    if (order.cancelled_by === "auto") {
      const { data: revived, error: reviveError } = await supabaseAdmin
        .from("orders")
        .update({
          payment_status: "paid",
          order_status: "confirmed",
          razorpay_payment_id,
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
  error_description: string
): Promise<number> {
  const { data: order, error } = await supabaseAdmin
    .from("orders")
    .select("id, payment_status")
    .eq("razorpay_order_id", razorpay_order_id)
    .single();

  if (error || !order) {
    logger.error(`[Webhook] payment.failed: Order not found for razorpay_order_id=${razorpay_order_id}`);
    return 500;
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
        order_status: "created",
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

// --- Types for Razorpay Webhook Event ---

/** HUNT-015b: reconcile provider refund events to the DB order. */
async function handleRefundEvent(event: string, razorpay_payment_id: string, refund_id: string): Promise<number> {
  const { data: order, error } = await supabaseAdmin
    .from("orders")
    .select("id, payment_status")
    .eq("razorpay_payment_id", razorpay_payment_id)
    .single();

  if (error || !order) {
    // Untraceable provider refund (HUNT-013 orphan): log loudly, ack so the
    // event is not retried forever; the reconcile cron surfaces it.
    logger.error(`[Webhook] ${event}: no DB order for payment ${razorpay_payment_id} (refund ${refund_id})`);
    return 200;
  }

  if (event === "refund.processed") {
    const { error: updateError } = await supabaseAdmin
      .from("orders")
      .update({ payment_status: "refunded" })
      .eq("id", order.id)
      .in("payment_status", ["refund_processing", "requires_refund", "paid"]);
    if (updateError) {
      logger.error(`[Webhook] refund.processed: DB update failed for order ${order.id}:`, updateError);
      return 500;
    }
    logger.log(`[Webhook] refund.processed: Order ${order.id} marked refunded (refund ${refund_id}).`);
    return 200;
  }

  if (event === "refund.failed") {
    // Money may still be captured: never revert to paid, flag for retry/review.
    const { error: updateError } = await supabaseAdmin
      .from("orders")
      .update({ payment_status: "requires_refund" })
      .eq("id", order.id)
      .in("payment_status", ["refund_processing", "requires_refund"]);
    if (updateError) {
      logger.error(`[Webhook] refund.failed: DB update failed for order ${order.id}:`, updateError);
      return 500;
    }
    logger.log(`[Webhook] refund.failed: Order ${order.id} flagged requires_refund (refund ${refund_id}).`);
    return 200;
  }

  // refund.created: a refund is in motion — record it if the order was paid.
  const { error: updateError } = await supabaseAdmin
    .from("orders")
    .update({ payment_status: "refund_processing" })
    .eq("id", order.id)
    .in("payment_status", ["paid", "requires_refund"]);
  if (updateError) {
    logger.error(`[Webhook] refund.created: DB update failed for order ${order.id}:`, updateError);
    return 500;
  }
  logger.log(`[Webhook] refund.created: Order ${order.id} marked refund_processing (refund ${refund_id}).`);
  return 200;
}

interface RazorpayWebhookEvent {
  entity: string;
  account_id: string;
  event: "payment.captured" | "payment.failed" | "payment.authorized" | string;
  contains: string[];
    payload: {
      payment?: {
        entity: {
          id: string;
          order_id: string;
          status: string;
          amount: number;
          currency: string;
          error_description?: string;
          error_code?: string;
        };
      };
      refund?: {
        entity: {
          id: string;
          payment_id: string;
          status: string;
        };
      };
    order?: {
      entity: {
        id: string;
        status: string;
      };
    };
  };
  created_at: number;
}
