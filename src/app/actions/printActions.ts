'use server';

import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { verifyAdminSession } from '@/lib/auth';
import { getDeploymentTenantId } from '@/lib/razorpayCredentials';
import { isValidUUID } from '@/lib/validation';
import { formatFriendlyId } from '@/lib/formatFriendlyId';
import { logger } from '@/lib/logger';
import { decryptPickupOtp } from '@/lib/pickupOtp';
import type { PrintDTO, PrintItem } from '@/types/print';

function parseItems(raw: unknown): PrintItem[] {
  let arr: unknown = raw;
  if (typeof raw === 'string') {
    try { arr = JSON.parse(raw); } catch { return []; }
  }
  if (!Array.isArray(arr)) return [];
  return arr.map((it) => {
    const item = it as { name?: unknown; price?: unknown; quantity?: unknown };
    return {
      name: String(item.name ?? ''),
      price: Number(item.price ?? 0),
      quantity: Number(item.quantity ?? 0),
    };
  });
}

export async function getOrderForPrint(orderId: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  if (!isValidUUID(orderId)) {
    return { success: false, error: 'Invalid order ID' };
  }

  try {
    const { data: order, error } = await supabaseAdmin
      .from('orders')
      .select('id, friendly_id, customer_name, customer_phone, delivery_address, items, total_amount, discount_amount, delivery_fee, payment_method, payment_status, order_status, created_at, tax_amount, tax_rate')
      .eq('id', orderId)
      .maybeSingle();

    if (error || !order) return { success: false, error: 'Order not found' };
    if (order.order_status === 'cancelled') {
      return { success: false, error: 'Cannot print a cancelled order' };
    }

    let tenantId: string | null = null;
    try {
      tenantId = await getDeploymentTenantId();
    } catch {
      tenantId = null;
    }

    let profile: {
      name: string | null; phone: string | null; address: string | null;
      city: string | null; state: string | null; pincode: string | null;
      gstin: string | null; tax_enabled: boolean | null;
      fssai_license: string | null; gst_rate: number | null; bill_footer: string | null;
    } | null = null;

    if (tenantId) {
      const { data } = await supabaseAdmin
        .from('restaurant_profile')
        .select('name, phone, address, city, state, pincode, gstin, tax_enabled, fssai_license, gst_rate, bill_footer')
        .eq('restaurant_id', tenantId)
        .maybeSingle();
      profile = data;
    }

    const items = parseItems(order.items);
    const itemsSubtotal = items.reduce((sum, it) => sum + it.price * it.quantity, 0);

    let pickupCode: string | undefined;
    if (order.order_status === 'preparing' || order.order_status === 'ready') {
      try {
        const { data: codeRow, error: codeErr } = await supabaseAdmin
          .from('order_pickup_codes')
          .select('code_enc, closed_at')
          .eq('order_id', orderId)
          .maybeSingle();
        if (codeErr) throw new Error(codeErr.message);
        if (codeRow && !codeRow.closed_at) {
          const code = decryptPickupOtp(codeRow.code_enc);
          if (!code) logger.warn('[getOrderForPrint] pickup code undecryptable for order', orderId);
          pickupCode = code ?? undefined;
        }
      } catch (err) {
        logger.warn('[getOrderForPrint] pickup code load failed — printing without it:', err);
      }
    }

    const dto: PrintDTO = {
      orderNo: formatFriendlyId(order.friendly_id, order.id),
      createdAt: order.created_at ?? '',
      customerName: order.customer_name ?? '',
      customerPhone: order.customer_phone ?? '',
      customerAddress: order.delivery_address ?? '',
      items,
      itemsSubtotal: Math.round((itemsSubtotal + Number.EPSILON) * 100) / 100,
      discountAmount: Number(order.discount_amount ?? 0),
      deliveryFee: Number(order.delivery_fee ?? 0),
      totalAmount: Number(order.total_amount ?? 0),
      taxAmount: order.tax_amount != null ? Number(order.tax_amount) : undefined,
      taxRate: order.tax_rate != null ? Number(order.tax_rate) : undefined,
      paymentMethod: order.payment_method ?? 'online',
      paymentStatus: order.payment_status ?? 'pending',
      pickupCode,
      restaurant: {
        name: profile?.name ?? '',
        address: profile?.address ?? '',
        city: profile?.city ?? '',
        state: profile?.state ?? '',
        pincode: profile?.pincode ?? '',
        phone: profile?.phone ?? '',
        gstin: profile?.gstin ?? '',
        fssaiLicense: profile?.fssai_license ?? '',
        gstRate: Number(profile?.gst_rate ?? 5),
        billFooter: profile?.bill_footer ?? '',
        taxEnabled: profile?.tax_enabled ?? false,
      },
    };

    return { success: true, data: dto };
  } catch (err) {
    logger.error('[getOrderForPrint] failed:', err);
    const message = err instanceof Error ? err.message : 'Failed to load order for printing';
    return { success: false, error: message };
  }
}
