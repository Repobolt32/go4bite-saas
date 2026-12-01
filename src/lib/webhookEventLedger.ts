import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { logger } from '@/lib/logger';
import type { Json } from '@/types/database.types';

export type WebhookClaim = 'claimed' | 'reclaim' | 'in_flight' | 'duplicate' | 'unavailable';

export function toWebhookClaim(value: unknown): WebhookClaim {
  if (value === 'claimed' || value === 'reclaim' || value === 'in_flight' || value === 'duplicate') return value;
  return 'unavailable';
}

export async function claimWebhookEvent(
  eventId: string,
  eventType: string,
  payload?: unknown
): Promise<WebhookClaim> {
  try {
    const { data, error } = await supabaseAdmin.rpc('claim_webhook_event', {
      p_event_id: eventId,
      p_event_type: eventType,
      p_payload: (payload ?? null) as Json,
    });
    if (error) {
      logger.error(`[Webhook] ledger write failed for ${eventId}:`, error);
      return 'unavailable';
    }
    return toWebhookClaim(data);
  } catch (err) {
    logger.error(`[Webhook] ledger unavailable for ${eventId}:`, err);
    return 'unavailable';
  }
}

export async function finalizeWebhookEvent(
  eventId: string,
  status: 'processed' | 'failed',
  lastError?: string
): Promise<boolean> {
  try {
    const { data, error } = await supabaseAdmin.rpc('finalize_webhook_event', {
      p_event_id: eventId,
      p_status: status,
      p_last_error: (lastError ?? null) as unknown as string | undefined,
    });
    if (error) {
      logger.error(`[Webhook] ledger finalize failed for ${eventId}:`, error);
      return false;
    }
    return data === true;
  } catch (err) {
    logger.error(`[Webhook] ledger finalize threw for ${eventId}:`, err);
    return false;
  }
}
