import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { logger } from "@/lib/logger";
import { processRazorpayEvent, type RazorpayWebhookEvent } from "@/lib/webhookHandlers";
import { claimWebhookEvent, finalizeWebhookEvent } from "@/lib/webhookEventLedger";

export interface WebhookReplaySummary {
  replayed: number;
  ok: number;
  failed: number;
}

export interface WebhookReplayOptions {
  restaurantId?: string | null;
}

async function eventBelongsToTenant(
  payload: RazorpayWebhookEvent,
  restaurantId: string
): Promise<boolean> {
  const razorpayOrderId = payload.payload?.payment?.entity?.order_id;
  const razorpayPaymentId =
    payload.payload?.refund?.entity?.payment_id ?? payload.payload?.payment?.entity?.id;

  if (razorpayOrderId) {
    const { data } = await supabaseAdmin
      .from("orders")
      .select("restaurant_id")
      .eq("razorpay_order_id", razorpayOrderId)
      .maybeSingle();
    return data?.restaurant_id === restaurantId;
  }

  if (razorpayPaymentId) {
    const { data } = await supabaseAdmin
      .from("orders")
      .select("restaurant_id")
      .eq("razorpay_payment_id", razorpayPaymentId)
      .maybeSingle();
    return data?.restaurant_id === restaurantId;
  }

  return false;
}

export async function replayStaleWebhookEvents(
  options?: WebhookReplayOptions
): Promise<WebhookReplaySummary> {
  const cutoff = new Date(Date.now() - 15 * 60 * 1000).toISOString();

  const { data: rows, error } = await supabaseAdmin
    .from("webhook_events")
    .select("event_id, event_type, payload")
    .in("status", ["processing", "failed"])
    .lt("updated_at", cutoff)
    .lt("attempts", 25)
    .not("payload", "is", null)
    .order("updated_at", { ascending: true })
    .limit(25);

  if (error) {
    logger.error("[WebhookReplay] DB query failed:", error);
    throw new Error(`DB query failed: ${error.message}`);
  }

  const summary: WebhookReplaySummary = {
    replayed: 0,
    ok: 0,
    failed: 0,
  };

  const scopedTenantId = options?.restaurantId ?? null;

  for (const row of rows ?? []) {
    if (!row.payload || typeof row.payload !== "object") continue;

    const eventPayload = row.payload as unknown as RazorpayWebhookEvent;
    if (scopedTenantId) {
      const owned = await eventBelongsToTenant(eventPayload, scopedTenantId);
      if (!owned) continue;
    }

    // Re-claim through the ledger so attempts increments and a concurrent
    // delivery (or another replayer) cannot run the same event twice.
    const claim = await claimWebhookEvent(row.event_id, row.event_type, row.payload);
    if (claim !== "claimed" && claim !== "reclaim") continue;

    summary.replayed++;
    try {
      const outcome = scopedTenantId
        ? await processRazorpayEvent(eventPayload, { expectedTenantId: scopedTenantId })
        : await processRazorpayEvent(eventPayload);
      if (outcome.status >= 500) {
        await finalizeWebhookEvent(row.event_id, "failed", `replayer handler exited ${outcome.status}`);
        summary.failed++;
      } else if (outcome.ledgerNote) {
        await finalizeWebhookEvent(row.event_id, "processed", outcome.ledgerNote);
        summary.ok++;
      } else {
        await finalizeWebhookEvent(row.event_id, "processed");
        summary.ok++;
      }
    } catch (err) {
      logger.error(`[WebhookReplay] Error replaying event ${row.event_id}:`, err);
      await finalizeWebhookEvent(
        row.event_id,
        "failed",
        err instanceof Error ? err.message : "replayer error"
      );
      summary.failed++;
    }
  }

  return summary;
}
