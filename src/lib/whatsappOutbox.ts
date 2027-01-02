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
import { formatFriendlyId } from '@/lib/formatFriendlyId';
import { CUSTOMER_UNAVAILABLE_ALERT_EVENT } from '@/lib/customerUnavailable';

function buildAlertParameters(order: {
  id?: string | null;
  friendly_id?: string | null;
  customer_name?: string | null;
}): [string, string] {
  const rawName = (order.customer_name || '').trim();
  const firstName = rawName.split(/\s+/)[0] || 'there';
  const orderRef = order.id
    ? formatFriendlyId(order.friendly_id, order.id)
    : order.friendly_id && order.friendly_id.trim()
      ? order.friendly_id.trim()
      : 'ORDER';
  return [firstName, orderRef];
}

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
 * Processes due WhatsApp outbox rows: order confirmations and (#214) urgent
 * customer-unavailable alerts.
 *
 * Fails closed without claiming when WhatsApp transport or no template config
 * is available. Confirmation rows need the confirmation template + tracking
 * base; urgent alerts need the alert template and never need a tracking URL.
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
  const hasAlertTemplate = Boolean(
    process.env.WHATSAPP_CUSTOMER_UNAVAILABLE_TEMPLATE_NAME?.trim(),
  );
  const confirmationConfigured = hasTemplate && hasTrackingBase;

  if (
    !isEnabled ||
    !hasPhoneId ||
    !hasToken ||
    (!confirmationConfigured && !hasAlertTemplate)
  ) {
    return { skipped: 'not_configured' };
  }

  const scopedTenantId = options?.restaurantId ?? null;
  const claimParams = scopedTenantId
    ? { p_limit: limit, p_restaurant_id: scopedTenantId }
    : { p_limit: limit };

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
      const eventType =
        typeof row.event_type === 'string' && row.event_type
          ? row.event_type
          : 'order_confirmation';
      const isUrgentAlert = eventType === CUSTOMER_UNAVAILABLE_ALERT_EVENT;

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

      // Urgent alerts are tenant-scoped: an order without a tenant fails closed.
      if (isUrgentAlert && !order.restaurant_id) {
        await supabaseAdmin.rpc('finish_whatsapp_outbox', {
          p_id: row.id,
          p_status: 'skipped',
          p_error: 'Tenant unavailable',
        });
        skipped++;
        continue;
      }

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

      // 5. Resolve tenant slug/status. Alerts require an active tenant but no
      // tracking link; confirmations additionally need a valid slug.
      let tenantSlug: string | undefined;
      if (order.restaurant_id) {
        const { data: restaurant, error: tenantErr } = await supabaseAdmin
          .from('restaurants')
          .select('slug, status')
          .eq('id', order.restaurant_id)
          .single();

        const validSlug = normalizeTenantSlug(restaurant?.slug);
        if (
          tenantErr ||
          !restaurant ||
          restaurant.status !== 'active' ||
          (!isUrgentAlert && !validSlug)
        ) {
          await supabaseAdmin.rpc('finish_whatsapp_outbox', {
            p_id: row.id,
            p_status: 'skipped',
            p_error: 'Tenant unavailable',
          });
          skipped++;
          continue;
        }
        tenantSlug = validSlug ?? undefined;
      } else if (isUrgentAlert) {
        await supabaseAdmin.rpc('finish_whatsapp_outbox', {
          p_id: row.id,
          p_status: 'skipped',
          p_error: 'Tenant unavailable',
        });
        skipped++;
        continue;
      }

      let sendOptions: {
        to: string;
        parameters: string[];
        templateName?: string;
        templateLang?: string;
      };

      if (isUrgentAlert) {
        // Tenant-aware template config: optional per-tenant override, then env.
        let tenantTemplateName: string | null = null;
        let tenantTemplateLang: string | null = null;
        if (order.restaurant_id) {
          try {
            const { data: settings } = await supabaseAdmin
              .from('restaurant_settings_v2')
              .select(
                'customer_unavailable_alert_template_name, customer_unavailable_alert_template_lang'
              )
              .eq('restaurant_id', order.restaurant_id)
              .maybeSingle();
            const cfg = settings as
              | {
                  customer_unavailable_alert_template_name?: string | null;
                  customer_unavailable_alert_template_lang?: string | null;
                }
              | null;
            tenantTemplateName = cfg?.customer_unavailable_alert_template_name?.trim() || null;
            tenantTemplateLang = cfg?.customer_unavailable_alert_template_lang?.trim() || null;
          } catch (cfgErr) {
            logger.warn('[whatsappOutbox] tenant alert template config read failed:', cfgErr);
          }
        }

        const envAlertTemplate =
          process.env.WHATSAPP_CUSTOMER_UNAVAILABLE_TEMPLATE_NAME?.trim() || null;
        const alertTemplate = tenantTemplateName || envAlertTemplate;
        if (!alertTemplate) {
          await supabaseAdmin.rpc('finish_whatsapp_outbox', {
            p_id: row.id,
            p_status: 'failed',
            p_error:
              'Missing required WhatsApp urgent alert template configuration (WHATSAPP_CUSTOMER_UNAVAILABLE_TEMPLATE_NAME)',
          });
          failed++;
          continue;
        }
        const alertLang =
          tenantTemplateLang ||
          process.env.WHATSAPP_CUSTOMER_UNAVAILABLE_TEMPLATE_LANG?.trim() ||
          process.env.WHATSAPP_TEMPLATE_LANG?.trim() ||
          'en';

        sendOptions = {
          to: phone,
          parameters: buildAlertParameters(order),
          templateName: alertTemplate,
          templateLang: alertLang,
        };
      } else {
        if (!hasTemplate || !hasTrackingBase) {
          await supabaseAdmin.rpc('finish_whatsapp_outbox', {
            p_id: row.id,
            p_status: 'pending',
            p_error: 'Confirmation template configuration not available',
            p_next_attempt_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
          });
          skipped++;
          continue;
        }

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

        sendOptions = {
          to: phone,
          parameters: buildWhatsAppOrderParameters(order, trackingUrl),
        };
      }

      const sendResult = await sendWhatsAppTemplate(sendOptions);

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
