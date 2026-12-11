import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { logger } from "@/lib/logger";
import type { RazorpayWebhookEvent } from "@/lib/webhookHandlers";

/**
 * S1-03: resolve the order tenant for a Razorpay event WITHOUT mutating state.
 *
 * Payment events carry the Razorpay order id; refund events carry the payment
 * id. Both are stored on the tenant's order, so a read-only lookup identifies
 * which tenant's webhook secret must verify the signature.
 *
 * Returns null for unknown orders and events with no order reference. The
 * caller must treat null as inert: acknowledge and change nothing.
 */
export async function resolveWebhookEventTenantId(
  event: RazorpayWebhookEvent
): Promise<string | null> {
  const orderId = event.payload?.payment?.entity?.order_id;
  const paymentId =
    event.payload?.payment?.entity?.id ?? event.payload?.refund?.entity?.payment_id;

  if (orderId) {
    const { data, error } = await supabaseAdmin
      .from("orders")
      .select("restaurant_id")
      .eq("razorpay_order_id", orderId)
      .maybeSingle();
    if (error) {
      logger.error("[Webhook] tenant lookup by razorpay_order_id failed:", error);
      return null;
    }
    if (data?.restaurant_id) return data.restaurant_id;
  }

  if (paymentId) {
    const { data, error } = await supabaseAdmin
      .from("orders")
      .select("restaurant_id")
      .eq("razorpay_payment_id", paymentId)
      .maybeSingle();
    if (error) {
      logger.error("[Webhook] tenant lookup by razorpay_payment_id failed:", error);
      return null;
    }
    if (data?.restaurant_id) return data.restaurant_id;
  }

  return null;
}
