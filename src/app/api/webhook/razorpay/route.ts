import { NextRequest, NextResponse } from "next/server";
import Razorpay from "razorpay";
import { rateLimit } from "@/lib/rateLimit";
import { getClientIp } from "@/lib/clientIp";
import { logger } from "@/lib/logger";
import { resolveRazorpayCredentials } from "@/lib/razorpayCredentials";
import { claimWebhookEvent, finalizeWebhookEvent } from "@/lib/webhookEventLedger";
import { processRazorpayEvent, type RazorpayWebhookEvent } from "@/lib/webhookHandlers";
import { lookupWebhookOrder, resolveWebhookPathTenant } from "@/lib/webhookTenant";

const HANDLED_EVENTS = new Set([
  "payment.captured",
  "payment.failed",
  "refund.created",
  "refund.processed",
  "refund.failed",
]);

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
    if (!signature) {
      return NextResponse.json({ error: "Missing x-razorpay-signature header" }, { status: 400 });
    }

    // S4-08: tenant identity comes only from the URL path. The proxy strips
    // `/<slug>` and sets the tenant header on the rewritten request; a request
    // without a resolvable path tenant is rejected before anything is parsed.
    const tenant = await resolveWebhookPathTenant(req.headers);
    if (!tenant) {
      logger.warn("[Webhook] No active tenant in the request path — rejected without processing.");
      return NextResponse.json({ error: "Unknown restaurant webhook path" }, { status: 400 });
    }

    let webhookSecret: string;
    try {
      webhookSecret = (await resolveRazorpayCredentials(tenant.id)).webhookSecret;
    } catch (err) {
      logger.error('[Webhook] tenant/credential resolution failed:', err);
      return NextResponse.json(
        { error: 'Webhook configuration unavailable — check the restaurant tenant and Razorpay credentials.' },
        { status: 503 }
      );
    }
    if (!webhookSecret) {
      logger.error(`[Webhook] webhook secret is not configured for tenant ${tenant.id}`);
      return NextResponse.json(
        { error: 'Webhook secret not configured — set RAZORPAY_WEBHOOK_SECRET or save it in Payment settings.' },
        { status: 503 }
      );
    }

    // Verify the HMAC over the RAW body with the path tenant's secret BEFORE
    // parsing. A signature from another restaurant fails here and changes
    // nothing.
    const isValid = Razorpay.validateWebhookSignature(body, signature, webhookSecret);
    if (!isValid) {
      logger.warn(`[Webhook] Invalid signature for tenant ${tenant.id}`);
      return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
    }

    let event: RazorpayWebhookEvent;
    try {
      event = JSON.parse(body) as RazorpayWebhookEvent;
    } catch {
      logger.error("[Webhook] Malformed JSON payload");
      return NextResponse.json({ error: "Malformed JSON" }, { status: 400 });
    }

    if (!event || typeof event.event !== "string") {
      logger.error("[Webhook] Malformed JSON payload");
      return NextResponse.json({ error: "Malformed JSON" }, { status: 400 });
    }

    if (!HANDLED_EVENTS.has(event.event)) {
      logger.log(`[Webhook] Unhandled event type: ${event.event} — acknowledged without processing.`);
      return NextResponse.json({ received: true, unhandled: true });
    }

    // Classify the referenced order without mutating state. Unknown orders are
    // inert (ack so the provider stops retrying); an order owned by another
    // restaurant is rejected with a client error.
    const orderLookup = await lookupWebhookOrder(event);
    if (orderLookup.kind === "error") {
      return NextResponse.json({ error: "Webhook lookup failed" }, { status: 500 });
    }
    if (orderLookup.kind === "unknown") {
      logger.warn(
        `[Webhook] ${event.event}: no order tenant resolved for tenant ${tenant.id} — acknowledged without processing.`
      );
      return NextResponse.json({ received: true, ignored: "unknown order" });
    }
    if (orderLookup.kind === "found" && orderLookup.restaurantId !== tenant.id) {
      logger.warn(
        `[Webhook] ${event.event}: order belongs to another restaurant — rejected for tenant ${tenant.id}.`
      );
      return NextResponse.json({ error: "Event does not belong to this restaurant" }, { status: 400 });
    }

    logger.log(`[Webhook] Received event: ${event.event} (tenant ${tenant.id})`);

    // Replay/flood guard: Razorpay sends a stable x-razorpay-event-id per
    // delivery. Claim it atomically for THIS tenant before touching money/orders.
    const eventId = req.headers.get("x-razorpay-event-id");
    if (!eventId) {
      logger.warn(`[Webhook] Missing x-razorpay-event-id for ${event.event} — rejecting replayable event`);
      return NextResponse.json({ error: "Missing x-razorpay-event-id header" }, { status: 400 });
    }

    const claim = await claimWebhookEvent(tenant.id, eventId, event.event, event);
    if (claim === "duplicate") {
      logger.log(`[Webhook] Duplicate event ${eventId} (${event.event}) for tenant ${tenant.id} — acknowledged without reprocessing.`);
      return NextResponse.json({ received: true, duplicate: true });
    }
    if (claim === "in_flight") {
      return NextResponse.json({ received: true, duplicate: true, in_flight: true }, { status: 503 });
    }
    if (claim === "unavailable") {
      return NextResponse.json({ error: "Webhook ledger unavailable" }, { status: 500 });
    }

    try {
      const outcome = await processRazorpayEvent(event, { expectedTenantId: tenant.id });
      if (outcome.status >= 500) {
        await finalizeWebhookEvent(tenant.id, eventId, "failed", `handler exited ${outcome.status}`);
        return NextResponse.json({ error: "Webhook processing failed" }, { status: outcome.status });
      }
      await finalizeWebhookEvent(tenant.id, eventId, "processed", outcome.ledgerNote);
      return NextResponse.json({ received: true }, { status: outcome.status });
    } catch (err) {
      logger.error("[Webhook] Internal error:", err);
      await finalizeWebhookEvent(tenant.id, eventId, "failed", err instanceof Error ? err.message : "handler error");
      return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
    }
  } catch (err) {
    logger.error("[Webhook] Internal error:", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
