import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { logger } from "@/lib/logger";
import { resolveTenantBySlug, type Tenant } from "@/lib/tenant";
import { TENANT_HEADER, normalizeTenantSlug } from "@/lib/tenantSlug";
import type { RazorpayWebhookEvent } from "@/lib/webhookHandlers";

/**
 * S4-08: Razorpay webhooks are path-scoped. The proxy strips `/<slug>` from the
 * URL and sets the tenant header on the rewritten request; the route must never
 * derive its tenant from the payload body.
 */
export interface TenantHeaderSource {
  get(name: string): string | null | undefined;
}

export async function resolveWebhookPathTenant(
  source: TenantHeaderSource
): Promise<Tenant | null> {
  const slug = normalizeTenantSlug(source.get(TENANT_HEADER));
  if (!slug) return null;

  const tenant = await resolveTenantBySlug(slug);
  if (!tenant || tenant.status !== "active") return null;
  return tenant;
}

/**
 * Read-only classification of the order a verified event references.
 *
 * The route uses this to keep a wrong-path event inert:
 * - `no_reference`: the payload carries no order/payment id; the handler
 *   decides (and normally rejects) it.
 * - `unknown`: no order owns the reference — acknowledge without processing.
 * - `found`: the referenced order's tenant; a mismatch is rejected.
 * - `error`: the lookup failed; return 500 so the provider retries.
 *
 * This lookup is a global existence check only. Every state change runs after
 * the caller has asserted `restaurantId` against the path tenant.
 */
export type WebhookOrderLookup =
  | { kind: "no_reference" }
  | { kind: "unknown" }
  | { kind: "found"; restaurantId: string }
  | { kind: "error" };

export async function lookupWebhookOrder(
  event: RazorpayWebhookEvent
): Promise<WebhookOrderLookup> {
  const orderId = event.payload?.payment?.entity?.order_id;
  const paymentId =
    event.payload?.payment?.entity?.id ?? event.payload?.refund?.entity?.payment_id;

  if (!orderId && !paymentId) return { kind: "no_reference" };

  if (orderId) {
    const byOrder = await findOrderTenant("razorpay_order_id", orderId);
    if (byOrder.kind !== "missing") return byOrder;
  }

  if (paymentId) {
    const byPayment = await findOrderTenant("razorpay_payment_id", paymentId);
    return byPayment.kind === "missing" ? { kind: "unknown" } : byPayment;
  }

  return { kind: "unknown" };
}

type OrderLookupResult =
  | { kind: "found"; restaurantId: string }
  | { kind: "unknown" }
  | { kind: "missing" }
  | { kind: "error" };

async function findOrderTenant(
  column: "razorpay_order_id" | "razorpay_payment_id",
  value: string
): Promise<OrderLookupResult> {
  const { data, error } = await supabaseAdmin
    .from("orders")
    .select("restaurant_id")
    .eq(column, value)
    .maybeSingle();

  if (error) {
    logger.error(`[Webhook] tenant lookup by ${column} failed:`, error);
    return { kind: "error" };
  }
  if (!data) return { kind: "missing" };
  if (!data.restaurant_id) return { kind: "unknown" };
  return { kind: "found", restaurantId: data.restaurant_id };
}
