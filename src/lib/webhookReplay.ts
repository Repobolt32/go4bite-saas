import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { logger } from "@/lib/logger";
import { processRazorpayEvent, type RazorpayWebhookEvent } from "@/lib/webhookHandlers";
import { finalizeWebhookEvent } from "@/lib/webhookEventLedger";

export interface WebhookReplaySummary {
  replayed: number;
  ok: number;
  failed: number;
}

export async function replayStaleWebhookEvents(): Promise<WebhookReplaySummary> {
  const cutoff = new Date(Date.now() - 15 * 60 * 1000).toISOString();

  const { data: rows, error } = await supabaseAdmin
    .from("webhook_events")
    .select("event_id, payload")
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

  for (const row of rows ?? []) {
    if (!row.payload || typeof row.payload !== "object") continue;
    summary.replayed++;
    try {
      const handlerStatus = await processRazorpayEvent(row.payload as unknown as RazorpayWebhookEvent);
      if (handlerStatus >= 500) {
        await finalizeWebhookEvent(row.event_id, "failed", `replayer handler exited ${handlerStatus}`);
        summary.failed++;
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
