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

interface StaleWebhookRow {
  restaurant_id: string | null;
  event_id: string;
  event_type: string;
  payload: unknown;
}

/**
 * S4-08: every ledger row belongs to one tenant. Replay claims and finalizes
 * with that row's tenant, so the provider event id is deduplicated per
 * restaurant. A legacy row without a tenant cannot be safely scoped and is
 * skipped.
 */
export async function replayStaleWebhookEvents(
  options?: WebhookReplayOptions
): Promise<WebhookReplaySummary> {
  const cutoff = new Date(Date.now() - 15 * 60 * 1000).toISOString();

  const { data: rows, error } = await supabaseAdmin
    .from("webhook_events")
    .select("restaurant_id, event_id, event_type, payload")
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

  for (const row of (rows ?? []) as StaleWebhookRow[]) {
    const tenantId = row.restaurant_id;
    if (!tenantId) {
      logger.warn(`[WebhookReplay] skipping event ${row.event_id}: no restaurant_id on the ledger row`);
      continue;
    }
    if (scopedTenantId && tenantId !== scopedTenantId) continue;
    if (!row.payload || typeof row.payload !== "object") continue;

    const eventPayload = row.payload as unknown as RazorpayWebhookEvent;

    // Re-claim through the per-tenant ledger so attempts increments and a
    // concurrent delivery (or another replayer) cannot run the same event twice.
    const claim = await claimWebhookEvent(tenantId, row.event_id, row.event_type, row.payload);
    if (claim !== "claimed" && claim !== "reclaim") continue;

    summary.replayed++;
    try {
      const outcome = await processRazorpayEvent(eventPayload, { expectedTenantId: tenantId });
      if (outcome.status >= 500) {
        await finalizeWebhookEvent(tenantId, row.event_id, "failed", `replayer handler exited ${outcome.status}`);
        summary.failed++;
      } else if (outcome.ledgerNote) {
        await finalizeWebhookEvent(tenantId, row.event_id, "processed", outcome.ledgerNote);
        summary.ok++;
      } else {
        await finalizeWebhookEvent(tenantId, row.event_id, "processed");
        summary.ok++;
      }
    } catch (err) {
      logger.error(`[WebhookReplay] Error replaying event ${row.event_id}:`, err);
      await finalizeWebhookEvent(
        tenantId,
        row.event_id,
        "failed",
        err instanceof Error ? err.message : "replayer error"
      );
      summary.failed++;
    }
  }

  return summary;
}
