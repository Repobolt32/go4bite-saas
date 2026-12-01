import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { logger } from '@/lib/logger';
import {
  normalizePhoneNumber,
  buildWhatsAppOrderParameters,
  sendWhatsAppTemplate,
} from '@/lib/whatsapp';
import { buildTrackingUrl, getTrackingBaseUrl } from '@/lib/trackingToken';
import { normalizeTenantSlug } from '@/lib/tenantSlug';
import { recordCronHeartbeat } from '@/lib/cronHeartbeat';

export interface WhatsAppOutboxSummary {
  claimed: number;
  sent: number;
  failed: number;
  skipped: number;
  retried: number;
}

export type WhatsAppOutboxResult =
  | WhatsAppOutboxSummary
  | { skipped: 'not_configured' };

export interface RunWhatsAppOutboxOptions {
  restaurantId?: string | null;
  baseUrl?: string | null;
}

/**
 * Processes due confirmation messages from whatsapp_outbox.
 * Fails closed without claiming if WhatsApp or tracking URL is not configured.
 */
export async function runWhatsAppOutbox(
  limit: number = 5,
  options?: RunWhatsAppOutboxOptions
): Promise<WhatsAppOutboxResult> {
  const isEnabled = process.env.WHATSAPP_ENABLED === 'true';
  const hasPhoneId = Boolean(process.env.WHATSAPP_PHONE_NUMBER_ID);
  const hasToken = Boolean(process.env.WHATSAPP_ACCESS_TOKEN);
  const hasTemplate = Boolean(process.env.WHATSAPP_TEMPLATE_NAME);
  const baseUrl = options?.baseUrl || getTrackingBaseUrl();
  const hasTrackingBase = Boolean(baseUrl);

  if (!isEnabled || !hasPhoneId || !hasToken || !hasTemplate || !hasTrackingBase) {
    return { skipped: 'not_configured' };
  }

  const scopedTenantId = options?.restaurantId ?? null;
  const claimParams = scopedTenantId
    ? { p_limit: limit, p_restaurant_id: scopedTenantId }
    : { p_limit: limit };

  // Atomically claim rows via RPC
  const { data: claimedRows, error: claimErr } = await supabaseAdmin.rpc(
    'claim_whatsapp_outbox',
    claimParams
  );

  if (claimErr) {
    logger.error('[whatsappOutbox] Failed to claim rows from outbox:', claimErr);
    return { claimed: 0, sent: 0, failed: 0, skipped: 0, retried: 0 };
  }

  if (!claimedRows || claimedRows.length === 0) {
    return { claimed: 0, sent: 0, failed: 0, skipped: 0, retried: 0 };
  }

  let sent = 0;
  let failed = 0;
  let skipped = 0;
  let retried = 0;

  for (const row of claimedRows) {
    try {
      // Re-read order state to ensure fresh status and verify opt-in + tenant ownership
      const { data: order, error: orderErr } = await supabaseAdmin
        .from('orders')
        .select(
          'id, restaurant_id, friendly_id, customer_name, customer_phone, total_amount, order_status, payment_method, payment_status, whatsapp_opt_in, created_at, items'
        )
        .eq('id', row.order_id)
        .single();

      if (orderErr || !order) {
        await supabaseAdmin.rpc('finish_whatsapp_outbox', {
          p_id: row.id,
          p_status: 'failed',
          p_error: 'Order not found',
        });
        failed++;
        continue;
      }

      const rowTenantId = (row as { restaurant_id?: string | null }).restaurant_id ?? null;
      if (
        (scopedTenantId && order.restaurant_id !== scopedTenantId) ||
        (rowTenantId && order.restaurant_id !== rowTenantId)
      ) {
        await supabaseAdmin.rpc('finish_whatsapp_outbox', {
          p_id: row.id,
          p_status: 'skipped',
          p_error: 'Tenant mismatch',
        });
        skipped++;
        continue;
      }

      // Re-check eligibility:
      // 1. Opt-in withdrawn
      if (order.whatsapp_opt_in !== true) {
        await supabaseAdmin.rpc('finish_whatsapp_outbox', {
          p_id: row.id,
          p_status: 'skipped',
          p_error: 'Consent withdrawn',
        });
        skipped++;
        continue;
      }

      // 2. Cancelled or delivered
      if (order.order_status === 'cancelled' || order.order_status === 'delivered') {
        await supabaseAdmin.rpc('finish_whatsapp_outbox', {
          p_id: row.id,
          p_status: 'skipped',
          p_error: `Order is ${order.order_status}`,
        });
        skipped++;
        continue;
      }

      // 3. Stale (> 24 hours)
      const createdAtMs = order.created_at ? new Date(order.created_at).getTime() : 0;
      if (createdAtMs > 0 && Date.now() - createdAtMs > 24 * 60 * 60 * 1000) {
        await supabaseAdmin.rpc('finish_whatsapp_outbox', {
          p_id: row.id,
          p_status: 'skipped',
          p_error: 'Order older than 24h',
        });
        skipped++;
        continue;
      }

      // 4. Phone normalization
      const phone = normalizePhoneNumber(order.customer_phone);
      if (!phone) {
        await supabaseAdmin.rpc('finish_whatsapp_outbox', {
          p_id: row.id,
          p_status: 'skipped',
          p_error: 'Invalid phone number',
        });
        skipped++;
        continue;
      }

      // 5. Resolve tenant slug for tracking link when restaurant_id is set
      let tenantSlug: string | undefined;
      if (order.restaurant_id) {
        const { data: restaurant, error: tenantErr } = await supabaseAdmin
          .from('restaurants')
          .select('slug, status')
          .eq('id', order.restaurant_id)
          .single();

        const validSlug = normalizeTenantSlug(restaurant?.slug);
        if (tenantErr || !restaurant || restaurant.status !== 'active' || !validSlug) {
          await supabaseAdmin.rpc('finish_whatsapp_outbox', {
            p_id: row.id,
            p_status: 'skipped',
            p_error: 'Tenant unavailable',
          });
          skipped++;
          continue;
        }
        tenantSlug = validSlug;
      }

      // Generate tracking URL
      const trackingUrl = tenantSlug
        ? await buildTrackingUrl(order.id, {
            baseUrl,
            slug: tenantSlug,
            tenantId: order.restaurant_id,
          })
        : await buildTrackingUrl(order.id, baseUrl ? { baseUrl } : undefined);
      if (!trackingUrl) {
        await supabaseAdmin.rpc('finish_whatsapp_outbox', {
          p_id: row.id,
          p_status: 'failed',
          p_error: 'Failed to generate tracking URL',
        });
        failed++;
        continue;
      }

      // Build parameters
      const parameters = buildWhatsAppOrderParameters(order, trackingUrl);

      // Send template
      const sendResult = await sendWhatsAppTemplate({
        to: phone,
        parameters,
      });

      if (sendResult.status === 'sent') {
        await supabaseAdmin.rpc('finish_whatsapp_outbox', {
          p_id: row.id,
          p_status: 'sent',
          p_provider_message_id: sendResult.messageId,
        });
        sent++;
      } else if (sendResult.status === 'terminal') {
        await supabaseAdmin.rpc('finish_whatsapp_outbox', {
          p_id: row.id,
          p_status: 'failed',
          p_error: sendResult.error,
        });
        failed++;
        if (sendResult.authError) {
          logger.error('[whatsappOutbox] WhatsApp authentication failure:', sendResult.error);
          await recordCronHeartbeat('whatsapp-outbox', 'error', 'WhatsApp auth failed (401/403)').catch(() => {});
        }
      } else {
        // Retryable
        if (row.attempts >= 5) {
          await supabaseAdmin.rpc('finish_whatsapp_outbox', {
            p_id: row.id,
            p_status: 'failed',
            p_error: `Max retry attempts reached: ${sendResult.error}`,
          });
          failed++;
        } else {
          const backoffSchedule = [1, 5, 15, 30, 60];
          const backoffMinutes =
            backoffSchedule[
              Math.min(Math.max(row.attempts - 1, 0), backoffSchedule.length - 1)
            ];
          const nextAttemptAt = new Date(Date.now() + backoffMinutes * 60 * 1000).toISOString();

          await supabaseAdmin.rpc('finish_whatsapp_outbox', {
            p_id: row.id,
            p_status: 'pending',
            p_error: sendResult.error,
            p_next_attempt_at: nextAttemptAt,
          });
          retried++;
        }
      }
    } catch (rowErr) {
      logger.error(`[whatsappOutbox] Error processing row ${row.id}:`, rowErr);
      try {
        await supabaseAdmin.rpc('finish_whatsapp_outbox', {
          p_id: row.id,
          p_status: 'failed',
          p_error: rowErr instanceof Error ? rowErr.message : 'Unknown processing error',
        });
      } catch {
        // ignore fallback RPC failure
      }
      failed++;
    }
  }

  return { claimed: claimedRows.length, sent, failed, skipped, retried };
}
