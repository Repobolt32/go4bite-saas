import { tenantDb } from '@/lib/tenantDb';
import { logger } from '@/lib/logger';
import type { Json } from '@/types/database.types';

export type WebhookClaim = 'claimed' | 'reclaim' | 'in_flight' | 'duplicate' | 'unavailable';

export function toWebhookClaim(value: unknown): WebhookClaim {
  if (value === 'claimed' || value === 'reclaim' || value === 'in_flight' || value === 'duplicate') return value;
  return 'unavailable';
}

/**
 * S4-08: the replay claim is keyed by the path tenant. The composite ledger
 * RPC is reached through the tenant gatekeeper so `p_restaurant_id` is always
 * the server-resolved tenant.
 */
export async function claimWebhookEvent(
  tenantId: string,
  eventId: string,
  eventType: string,
  payload?: unknown
): Promise<WebhookClaim> {
  try {
    const { data, error } = await tenantDb(tenantId).rpc('claim_webhook_event', {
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
  tenantId: string,
  eventId: string,
  status: 'processed' | 'failed',
  lastError?: string
): Promise<boolean> {
  try {
    const { data, error } = await tenantDb(tenantId).rpc('finalize_webhook_event', {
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
