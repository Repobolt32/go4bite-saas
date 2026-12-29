import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { isValidUUID } from '@/lib/validation';
import { logger } from '@/lib/logger';
import { mintPickupCode } from '@/lib/pickupCode';
import { decryptPickupOtp } from '@/lib/pickupOtp';

export interface RiderInfo {
  name: string;
  phone: string;
  is_online: boolean | null;
}

export interface ReadOrderPickupCodeResult {
  success: boolean;
  data?: { code: string | null };
  error?: string;
}

/**
 * Shared server-side reader for an order's active pickup code.
 * Used by both `GET /api/admin/orders/[orderId]/pickup-code` and `getOrderPickupCode`.
 * The caller must resolve a concrete tenant (path, or the dev/E2E deployment
 * bridge); both order and pickup-code reads always filter by tenant.
 */
export async function readOrderPickupCode(
  orderId: string,
  tenantId: string,
): Promise<ReadOrderPickupCodeResult> {
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };
  try {
    const { data: order, error: orderErr } = await supabaseAdmin
      .from('orders')
      .select('order_status, restaurant_id')
      .eq('id', orderId)
      .eq('restaurant_id', tenantId)
      .single();

    if (orderErr || !order) return { success: false, error: 'Order not found' };

    if (order.order_status !== 'preparing' && order.order_status !== 'ready') {
      return { success: true, data: { code: null } };
    }

    const readCode = async () => {
      const { data, error } = await supabaseAdmin
        .from('order_pickup_codes')
        .select('code_enc, closed_at')
        .eq('order_id', orderId)
        .eq('restaurant_id', tenantId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data;
    };

    let codeRow = await readCode();

    // Pre-deploy orders may not have a row; mint lazily so the owner can show it.
    if (!codeRow) {
      const minted = await mintPickupCode(orderId, tenantId);
      if (!minted.success) return { success: false, error: minted.error };
      codeRow = await readCode();
    }

    if (!codeRow || codeRow.closed_at) {
      return { success: true, data: { code: null } };
    }

    const code = decryptPickupOtp(codeRow.code_enc);
    return { success: true, data: { code } };
  } catch (err) {
    logger.error('[readOrderPickupCode] failed:', err);
    return { success: false, error: 'Failed to load pickup code' };
  }
}

/**
 * Shared server-side reader for assigned rider metadata.
 * Used by both `GET /api/admin/riders/[riderId]` and `getRiderInfoById`.
 */
export async function readRiderInfoById(riderId: string): Promise<RiderInfo | null> {
  if (!isValidUUID(riderId)) return null;

  const { data, error } = await supabaseAdmin
    .from('riders')
    .select('name, phone, is_online')
    .eq('id', riderId)
    .single();

  if (error || !data) return null;
  return { name: data.name || '', phone: data.phone || '', is_online: data.is_online ?? null };
}
