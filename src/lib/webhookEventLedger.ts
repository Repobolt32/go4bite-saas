import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { logger } from '@/lib/logger';

export type WebhookClaim = 'claimed' | 'duplicate' | 'unavailable';

/**
 * Atomically claim a provider webhook event id.
 *
 * The DB function inserts into `webhook_events` with a PRIMARY KEY on
 * event_id and returns whether this caller won the insert. Concurrent
 * deliveries of the same event therefore see exactly one `claimed`.
 *
 * Fails closed: if the ledger cannot be reached we return `unavailable`
 * and the route answers 5xx so the provider retries instead of applying
 * an event that may already have been applied.
 */
export async function claimWebhookEvent(
  eventId: string,
  eventType: string,
): Promise<WebhookClaim> {
  try {
    const { data, error } = await supabaseAdmin.rpc('claim_webhook_event', {
      p_event_id: eventId,
      p_event_type: eventType,
    });
    if (error) {
      logger.error(`[Webhook] event ledger write failed for ${eventId}:`, error);
      return 'unavailable';
    }
    return data === true ? 'claimed' : 'duplicate';
  } catch (err) {
    logger.error(`[Webhook] event ledger unavailable for ${eventId}:`, err);
    return 'unavailable';
  }
}
