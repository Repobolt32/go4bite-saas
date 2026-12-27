'use server';

import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { verifyAdminSession } from '@/lib/auth';
import { revalidatePath, revalidateTag } from 'next/cache';
import { isValidUUID, isValidMenuItemId } from '@/lib/validation';
import { requireTenant, TenantResolutionError } from '@/lib/tenant';
import type { Tenant } from '@/lib/tenant';
import { getRequestTenant } from '@/lib/requestTenant';
import { tenantDb } from '@/lib/tenantDb';
import { logger } from '@/lib/logger';
import { initiateRefund } from '@/app/actions/ownerActions';
import { ensureReturnOtp } from '@/lib/otpIssuer';
import { scheduleRiderOrderPush } from '@/lib/riderPush';
import { computeOrderCancellation, type CancelStage } from '@/lib/cancellation';
import { closePickupCode } from '@/lib/pickupCode';
import { toOrderRecord, OrderRecord, OrderRow } from '@/types/orders';
import { detectImageType, extensionForImageType } from '@/lib/imageSignature';
import { readTodayCancelledOrders } from '@/lib/adminLayoutRead';
import {
  calculateRiderPayout,
  calculateTripPayout,
  resolveOrderBasePay,
  stripReturnPayOnCancel,
} from '@/lib/riderPayout';
import { getRiderPayoutConfig } from '@/lib/riderPayoutConfig';

const ALLOWED_ORDER_STATUSES = ['created', 'confirmed', 'preparing', 'ready', 'out_for_delivery', 'delivered', 'cancelled'];
const ALLOWED_PAYMENT_STATUSES = ['pending', 'paid', 'failed', 'requires_refund', 'refund_processing', 'refunded'];

// Tags are allow-listed to strings only: a non-string value inside the JSONB
// array would fail the customer-side zod parse and blank the whole menu.
function sanitizeTags(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return Array.from(new Set(
    input
      .filter((t): t is string => typeof t === 'string')
      .map((t) => t.trim().slice(0, 60))
      .filter(Boolean)
  )).slice(0, 10);
}

// S1-06: `cancelled` is deliberately absent from every post-Accept status.
// Once the owner accepts (confirmed -> preparing), the only owner exit is the
// audited `cancelOrderByOwner`; the bell's `ownerRejectOrder` covers the
// unaccepted side. Dashboard/admin cancel stays available only before Accept.
const VALID_ORDER_TRANSITIONS: Record<string, string[]> = {
  created: ['confirmed', 'cancelled'],
  confirmed: ['preparing', 'cancelled'],
  preparing: ['ready'],
  ready: ['out_for_delivery'],
  out_for_delivery: ['delivered'],
  delivered: [],
  cancelled: [],
};

const VALID_PAYMENT_TRANSITIONS: Record<string, string[]> = {
  pending: ['paid', 'requires_refund'],
  paid: ['requires_refund', 'refund_processing'],
  requires_refund: ['refund_processing', 'paid'],
  refund_processing: ['refunded', 'paid'],
  refunded: [],
  failed: ['pending'],
};

// Phase 0 batch hygiene: when an admin cancel / soft-delete
// hits a batched order pre-dispatch, the survivor keeps trip pricing for a trip
// that no longer exists unless we restore it. Clears batch_id and batch_index
// and restores the full solo earning (dead miles included). Voids the batches
// audit row; a harmless no-op while Phase 0 never writes one.
async function cleanupBatchSurvivors(batchId: string, excludedOrderId: string): Promise<{ success: boolean; error?: string }> {
  try {
    const { data: survivors, error: selectError } = await supabaseAdmin
      .from('orders')
      .select(
        'id, distance_km, rider_base_pay, rider_return_pay, rider_peak_pay, rider_earning, order_status, restaurant_id',
      )
      .eq('batch_id', batchId)
      .neq('id', excludedOrderId);

    if (selectError) {
      return { success: false, error: `survivor select failed: ${selectError.message}` };
    }

    for (const row of survivors ?? []) {
      const survivor = row as {
        id: string;
        distance_km?: number | null;
        rider_base_pay?: number | null;
        rider_return_pay?: number | null;
        rider_peak_pay?: number | null;
        rider_earning?: number | null;
        order_status: string | null;
        restaurant_id?: string | null;
      };
      if (survivor.order_status === 'delivered' || survivor.order_status === 'cancelled') continue;
      const updateData: {
        batch_id: null;
        batch_index: null;
        rider_earning?: number;
        rider_base_pay?: number;
        rider_return_pay?: number;
      } = { batch_id: null, batch_index: null };
      // #148 / #150: restore solo trip payout (base + return + own frozen peak).
      const frozenBase = resolveOrderBasePay({
        rider_base_pay: survivor.rider_base_pay,
        rider_earning: survivor.rider_earning,
      });
      const dist = survivor.distance_km != null ? Number(survivor.distance_km) : Number.NaN;
      if (Number.isFinite(dist) && dist >= 0) {
        const payoutConfig = await getRiderPayoutConfig(survivor.restaurant_id);
        const trip = calculateTripPayout(dist, payoutConfig, {
          frozenPeakPay: survivor.rider_peak_pay ?? 0,
        });
        const basePay = frozenBase ?? trip.basePay;
        updateData.rider_base_pay = basePay;
        updateData.rider_return_pay = trip.returnPay;
        updateData.rider_earning = basePay + trip.returnPay + trip.peakPay;
      } else if (frozenBase !== null) {
        const returnPay =
          survivor.rider_return_pay != null && Number.isFinite(Number(survivor.rider_return_pay))
            ? Number(survivor.rider_return_pay)
            : 0;
        const peakPay =
          survivor.rider_peak_pay != null && Number.isFinite(Number(survivor.rider_peak_pay))
            ? Number(survivor.rider_peak_pay)
            : 0;
        updateData.rider_earning = frozenBase + returnPay + peakPay;
      }
      const { error: updateError } = await supabaseAdmin
        .from('orders')
        .update(updateData, { count: 'exact' })
        .eq('id', survivor.id);
      if (updateError) {
        return { success: false, error: `survivor ${survivor.id} cleanup failed: ${updateError.message}` };
      }
    }

    const { error: deleteError } = await supabaseAdmin
      .from('batches')
      .delete()
      .eq('id', batchId);
    if (deleteError) {
      return { success: false, error: `batch audit delete failed: ${deleteError.message}` };
    }
    return { success: true };
  } catch (error) {
    logger.error('Failed to cleanup batch survivors:', error);
    return { success: false, error: 'cleanupBatchSurvivors threw' };
  }
}

export async function updateOrderStatus(
  orderId: string,
  status: string,
  reason?: string,
): Promise<{ success: boolean; error?: string; warning?: string }> {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };
  if (!ALLOWED_ORDER_STATUSES.includes(status)) return { success: false, error: `Invalid status: ${status}` };

  const { data: order, error: fetchError } = await supabaseAdmin
    .from('orders')
    .select('order_status, payment_status, payment_method, batch_id, rider_id, created_at, accepted_at, total_amount, items, delivery_fee, discount_amount, restaurant_id, distance_km, tax_amount, tax_rate, rider_earning, rider_base_pay, rider_return_pay, rider_peak_pay')
    .eq('id', orderId)
    .single();

  if (fetchError || !order) {
    return { success: false, error: 'Order not found' };
  }

  const currentStatus = order.order_status as string;
  if (currentStatus === status) {
    return { success: true };
  }

  const allowed = VALID_ORDER_TRANSITIONS[currentStatus];
  if (!allowed || !allowed.includes(status)) {
    return { success: false, error: `Cannot transition from '${currentStatus}' to '${status}'` };
  }

  if (status === 'delivered' && order.rider_id) {
    return {
      success: false,
      error: 'Rider completes delivery — use the rider app or the delivery override flow.',
    };
  }

  if (status === 'confirmed') {
    const paymentMethod = (order as { payment_method?: string | null }).payment_method;
    const isOnline = paymentMethod !== 'cod';
    if (isOnline && order.payment_status !== 'paid') {
      return { success: false, error: 'Cannot confirm online order until payment is paid' };
    }
  }

  const updateData: {
    order_status: string;
    cancelled_by?: string;
    cancel_reason?: string;
    rider_id?: string | null;
    delivered_at?: string | null;
    accepted_at?: string;
    payment_status?: string;
    cancellation_stage?: number;
    cancellation_fee_amount?: number;
    cancellation_refund_amount?: number;
    rider_earning?: number;
    rider_return_pay?: number;
    rider_peak_pay?: number;
    pickup_otp_verified_at?: string;
    manual_dispatch?: boolean;
    manual_dispatch_note?: string;
  } = { order_status: status };

  // S1-07: the cancellation stage is derived from accepted_at. The dashboard
  // "preparing" transition is an acceptance, so stamp the server time when the
  // order was not accepted through the owner bell.
  if (
    status === 'preparing' &&
    !(order as { accepted_at?: string | null }).accepted_at
  ) {
    updateData.accepted_at = new Date().toISOString();
  }

  if (status === 'out_for_delivery') {
    // VC-5.2: deliver_order refuses rows without pickup proof. An admin
    // force-move is an audited handover, so stamp the bypass explicitly
    // instead of creating an order the rider can never complete.
    updateData.pickup_otp_verified_at = new Date().toISOString();
    updateData.manual_dispatch = true;
    updateData.manual_dispatch_note = 'Admin forced out-for-delivery: pickup verified in person';
  }

  if (status === 'delivered') {
    updateData.delivered_at = new Date().toISOString();
    const paymentMethod = (order as { payment_method?: string | null }).payment_method;
    if (
      paymentMethod === 'cod' &&
      (order.payment_status === 'pending' || order.payment_status === 'failed')
    ) {
      updateData.payment_status = 'paid';
    }
  }

  let cancelStage: CancelStage | null = null;
  let refundAmount = 0;

  if (status === 'cancelled') {
    updateData.cancelled_by = 'admin';
    updateData.cancel_reason = reason || 'Cancelled by admin';
    // HUNT-001: a cancelled order must never retain a delivery timestamp.
    updateData.delivered_at = null;

    const storedTaxAmount = Number((order as { tax_amount?: number | null }).tax_amount ?? 0);
    const storedTaxRate = Number((order as { tax_rate?: number | null }).tax_rate ?? 0);

    let taxMode: 'exclusive' | 'inclusive' = 'exclusive';
    let taxEnabled = false;
    let gstRate = 0;

    if (storedTaxAmount > 0) {
      taxMode = 'exclusive';
      taxEnabled = true;
      gstRate = storedTaxRate > 0 ? storedTaxRate : 5;
    } else {
      taxMode = 'inclusive';
      const { data: profile } = await supabaseAdmin
        .from('restaurant_profile')
        .select('tax_enabled, gst_rate')
        .eq('restaurant_id', (order as { restaurant_id?: string | null }).restaurant_id ?? '')
        .maybeSingle();
      taxEnabled = Boolean((profile as { tax_enabled?: boolean | null } | null)?.tax_enabled);
      gstRate = Number((profile as { gst_rate?: number | null } | null)?.gst_rate ?? 0);
    }

    const cancellation = computeOrderCancellation({
      orderStatus: currentStatus,
      riderId: (order as { rider_id?: string | null }).rider_id ?? null,
      acceptedAt: (order as { accepted_at?: string | null }).accepted_at ?? null,
      items: ((order as { items?: Array<{ price?: number; quantity?: number }> }).items) ?? [],
      discountAmount: Number((order as { discount_amount?: number | null }).discount_amount ?? 0),
      deliveryFee: Number((order as { delivery_fee?: number | null }).delivery_fee ?? 0),
      totalAmount: Number((order as { total_amount?: number | null }).total_amount ?? 0),
      taxEnabled,
      gstRate,
      taxMode,
      cancelledBy: 'admin',
    });
    cancelStage = cancellation.stage;
    refundAmount = cancellation.refundAmount;
    updateData.cancellation_stage = cancelStage;
    // Admin/dashboard cancel is owner-caused: full refund, never a customer fee.
    updateData.cancellation_fee_amount = 0;
    updateData.cancellation_refund_amount = refundAmount;
    if (cancelStage === 3 && order.rider_id) {
      const stripped = stripReturnPayOnCancel({
        rider_base_pay: (order as { rider_base_pay?: number | null }).rider_base_pay,
        rider_earning: (order as { rider_earning?: number | null }).rider_earning,
      });
      Object.assign(updateData, stripped);
      if (stripped.rider_earning === undefined && order.distance_km != null) {
        const payoutConfig = await getRiderPayoutConfig(
          (order as { restaurant_id?: string | null }).restaurant_id,
        );
        const computed = calculateRiderPayout(Number(order.distance_km), payoutConfig);
        if (computed > 0) {
          updateData.rider_earning = computed;
        }
      }
    } else if (cancelStage === 2 && order.rider_id) {
      updateData.rider_earning = 0;
      updateData.rider_return_pay = 0;
      updateData.rider_peak_pay = 0;
    }
  }

  // BUG-014 race: guard the write with the status we validated against so a
  // concurrent rider/admin transition cannot slip through check-then-act.
  const { data: updated, error } = await supabaseAdmin
    .from('orders')
    .update(updateData)
    .eq('id', orderId)
    .eq('order_status', currentStatus)
    .select('id, payment_status')
    .single();

  if (error && error.code !== 'PGRST116') {
    logger.error('Failed to update order status:', error);
    return { success: false, error: error.message };
  }

  if (!updated) {
    return { success: false, error: 'Order status changed concurrently — please refresh.' };
  }

  if (status === 'cancelled') {
    void closePickupCode(orderId, 'cancelled', 'admin');
  }

  if (status === 'cancelled' && (order as { batch_id?: string | null }).batch_id && (cancelStage ?? 0) < 3) {
    const cleanup = await cleanupBatchSurvivors((order as { batch_id: string }).batch_id, orderId);
    if (!cleanup.success) {
      logger.error('[cancelOrder] batch cleanup failed:', cleanup.error);
      return { success: false, error: `Order cancelled, but batch cleanup failed: ${cleanup.error}` };
    }
  }

  if (status === 'cancelled' && cancelStage !== null) {
    const paymentMethod = (order as { payment_method?: string | null }).payment_method;
    const hadCapturedMoney =
      paymentMethod !== 'cod' &&
      (updated.payment_status === 'paid' || updated.payment_status === 'requires_refund');
    if (hadCapturedMoney && refundAmount > 0) {
      // P11: move the money to requires_refund BEFORE touching the provider.
      // If the fetch/refund call fails, the order is never left cancelled+paid
      // and the recovery sweep can retry it safely (exactly-once claim).
      if (updated.payment_status === 'paid') {
        const { error: flagError } = await supabaseAdmin
          .from('orders')
          .update({ payment_status: 'requires_refund' })
          .eq('id', orderId)
          .eq('payment_status', 'paid');
        if (flagError) {
          logger.error('[updateOrderStatus] Failed to flag requires_refund:', flagError);
        }
      }
      const deferRefund = cancelStage === 3 && Boolean((order as { rider_id?: string | null }).rider_id);
      if (deferRefund) {
        logger.log(`[updateOrderStatus] stage-3 refund deferred until food return: order=${orderId}`);
      } else {
        const refundRes = await initiateRefund(orderId, refundAmount);
        if (!refundRes.success) {
          logger.error('Refund initiation failed during admin cancellation:', refundRes.error);
          revalidatePath('/admin/orders');
          revalidatePath('/admin/reports');
          return {
            success: true,
            warning: `Order cancelled and refund flagged for retry: ${refundRes.error}. The recovery sweep will retry automatically.`,
          };
        }
      }
    } else {
      logger.log(
        `[updateOrderStatus] no-money cancel order=${orderId} stage=${cancelStage} method=${paymentMethod} amount=${refundAmount}`,
      );
    }

    // Part C: a stage-3 cancellation (order already dispatched) requires the
    // rider to bring the food back. Create the return record so the rider is
    // blocked from new offers until the owner confirms the handback.
    if (cancelStage === 3 && (order as { rider_id?: string | null }).rider_id) {
      const { error: returnError } = await supabaseAdmin.from('order_returns').insert({
        order_id: orderId,
        rider_id: (order as { rider_id: string }).rider_id,
        batch_id: (order as { batch_id?: string | null }).batch_id ?? null,
        status: 'pending',
        // ADR-0003/0005: no return-leg pay, ever. The delivery fee is paid once.
        return_leg_earning: 0,
        restaurant_id: (order as { restaurant_id?: string | null }).restaurant_id ?? null,
      });
      if (returnError && returnError.code !== '23505') {
        logger.error('Return record creation failed during stage-3 cancellation:', returnError);
        revalidatePath('/admin/orders');
        return {
          success: true,
          warning: `Order cancelled, but the return record failed: ${returnError.message}. The refund is held until the return is recorded — record it manually or use the admin refund override.`,
        };
      }
      const otpRes = await ensureReturnOtp(orderId);
      if (!otpRes.success) logger.warn('[stage3] return OTP not issued:', otpRes.error);
    }
  }

  if (status === 'preparing' || status === 'ready') {
    scheduleRiderOrderPush(orderId);
  }
  revalidatePath('/admin/orders');
  revalidatePath('/admin/reports');
  return { success: true };
}

export async function updatePaymentStatus(orderId: string, status: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };
  if (!ALLOWED_PAYMENT_STATUSES.includes(status)) return { success: false, error: `Invalid payment status: ${status}` };

  const { data: order, error: fetchError } = await supabaseAdmin
    .from('orders')
    .select('payment_status, payment_method')
    .eq('id', orderId)
    .single();

  if (fetchError || !order) {
    return { success: false, error: 'Order not found' };
  }

  const currentStatus = order.payment_status as string;
  if (currentStatus === status) {
    return { success: true };
  }

  const allowed = VALID_PAYMENT_TRANSITIONS[currentStatus];
  if (!allowed || !allowed.includes(status)) {
    return { success: false, error: `Cannot transition payment from '${currentStatus}' to '${status}'` };
  }

  if (currentStatus === 'pending' && status === 'paid') {
    const paymentMethod = (order as { payment_method?: string | null }).payment_method;
    const isOnline = paymentMethod !== 'cod';
    if (isOnline) {
      return { success: false, error: 'Use verified provider webhook/capture flow to mark online payment as paid' };
    }
  }

  const { data: updated, error } = await supabaseAdmin
    .from('orders')
    .update({ payment_status: status })
    .eq('id', orderId)
    .eq('payment_status', currentStatus)
    .select('id')
    .single();

  if (error && error.code !== 'PGRST116') {
    logger.error('Failed to update payment status:', error);
    return { success: false, error: error.message };
  }

  if (!updated) {
    return { success: false, error: 'Payment status changed concurrently — please refresh.' };
  }

  revalidatePath('/admin/orders');
  revalidatePath('/admin/reports');
  return { success: true };
}

export async function deleteOrder(orderId: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };

  // Only allow soft deletion of delivered or cancelled orders
  const { data: order } = await supabaseAdmin
    .from('orders')
    .select('order_status, batch_id, restaurant_id, cancellation_stage')
    .eq('id', orderId)
    .single();

  if (!order || !['delivered', 'cancelled'].includes(order.order_status || '')) {
    return { success: false, error: 'Only delivered or cancelled orders can be deleted.' };
  }

  const { error } = await supabaseAdmin
    .from('orders')
    .update({ deleted_at: new Date().toISOString() })
    .eq('id', orderId)
    .is('deleted_at', null);

  if (error) {
    logger.error('Failed to delete order:', error);
    return { success: false, error: error.message };
  }

  // S2-10: only a pre-dispatch cancellation dissolves the pair. A delivered
  // order or a stage-3 (dispatched) cancellation must leave the survivor's
  // batched pay and ETA untouched.
  const cancelledStage = Number((order as { cancellation_stage?: number | null }).cancellation_stage);
  const preDispatchCancel =
    order.order_status === 'cancelled' &&
    !((order as { cancellation_stage?: number | null }).cancellation_stage != null && cancelledStage >= 3);
  if (preDispatchCancel && (order as { batch_id?: string | null }).batch_id) {
    const cleanup = await cleanupBatchSurvivors((order as { batch_id: string }).batch_id, orderId);
    if (!cleanup.success) {
      logger.error('[deleteOrder] batch cleanup failed:', cleanup.error);
      return { success: false, error: `Order deleted, but batch cleanup failed: ${cleanup.error}` };
    }
  }

  revalidatePath('/admin/orders');
  revalidatePath('/admin/reports');
  return { success: true };
}

export async function toggleItemAvailability(id: string, isAvailable: boolean) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  if (!isValidMenuItemId(id)) return { success: false, error: 'Invalid menu item ID' };

  const { error } = await supabaseAdmin
    .from('menu_items')
    .update({ is_available: isAvailable })
    .eq('id', id);

  if (error) {
    logger.error('Failed to toggle availability:', error);
    return { success: false, error: error.message };
  }

  revalidatePath('/admin/menu');
  revalidatePath('/'); // Main menu
  return { success: true };
}

export async function updateItemPrice(id: string, price: number) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  if (!isValidMenuItemId(id)) return { success: false, error: 'Invalid menu item ID' };

  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
    return { success: false, error: 'Price must be a valid number greater than zero.' };
  }

  const { error } = await supabaseAdmin
    .from('menu_items')
    .update({ price })
    .eq('id', id);

  if (error) {
    logger.error('Failed to update price:', error);
    return { success: false, error: error.message };
  }

  revalidatePath('/admin/menu');
  revalidatePath('/'); // Main menu
  return { success: true };
}

export async function addMenuItem(item: {
  name: string;
  price: number;
  category: string;
  category_id?: string;
  image_url?: string;
  is_available: boolean;
  is_veg?: boolean;
  tags?: unknown;
}) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  if (typeof item.price !== 'number' || !Number.isFinite(item.price) || item.price <= 0) {
    return { success: false, error: 'Price must be a valid number greater than zero.' };
  }

  const name = typeof item.name === 'string' ? item.name.trim() : '';
  if (!name) return { success: false, error: 'Dish name is required.' };
  if (name.length > 200) return { success: false, error: 'Dish name must be 200 characters or fewer.' };

  if (item.category_id != null && !(typeof item.category_id === 'string' && isValidUUID(item.category_id))) {
    return { success: false, error: 'Invalid category ID' };
  }

  if (item.image_url != null && (typeof item.image_url !== 'string' || item.image_url.length > 2048)) {
    return { success: false, error: 'Invalid image URL.' };
  }

  // Explicit column allow-list — never spread caller input into the insert.
  const { data, error } = await supabaseAdmin
    .from('menu_items')
    .insert({
      name,
      price: item.price,
      category_id: item.category_id || null,
      image_url: item.image_url || null,
      is_available: item.is_available !== false,
      is_veg: item.is_veg !== false,
      tags: sanitizeTags(item.tags),
    })
    .select()
    .single();

  if (error) {
    logger.error('Failed to add menu item:', error);
    return { success: false, error: error.message };
  }

  revalidatePath('/admin/menu');
  revalidatePath('/');
  return { success: true, data: data ? { ...data, category: item.category } : null };
}

export async function updateMenuItem(id: string, updates: {
  name?: string;
  price?: number;
  category?: string;
  category_id?: string;
  image_url?: string;
  is_available?: boolean;
  is_veg?: boolean;
}) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  if (!isValidMenuItemId(id)) return { success: false, error: 'Invalid menu item ID' };

  // Field allow-list — server actions are callable endpoints, so unknown or
  // dangerous keys (id, created_at, ...) must never reach the UPDATE.
  const raw = updates as { [key: string]: unknown };
  const updateData: {
    name?: string;
    price?: number;
    category_id?: string | null;
    image_url?: string | null;
    is_available?: boolean;
    is_veg?: boolean;
    tags?: string[];
  } = {};

  if (raw.name !== undefined) {
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (!name) return { success: false, error: 'Dish name is required.' };
    if (name.length > 200) return { success: false, error: 'Dish name must be 200 characters or fewer.' };
    updateData.name = name;
  }
  if (raw.price !== undefined) {
    if (typeof raw.price !== 'number' || !Number.isFinite(raw.price) || raw.price <= 0) {
      return { success: false, error: 'Price must be a valid number greater than zero.' };
    }
    updateData.price = raw.price;
  }
  if (raw.category_id !== undefined) {
    if (raw.category_id === null) {
      updateData.category_id = null;
    } else if (typeof raw.category_id === 'string' && isValidUUID(raw.category_id)) {
      updateData.category_id = raw.category_id;
    } else {
      return { success: false, error: 'Invalid category ID' };
    }
  }
  if (raw.image_url !== undefined) {
    if (raw.image_url === null) {
      updateData.image_url = null;
    } else if (typeof raw.image_url === 'string' && raw.image_url.length <= 2048) {
      updateData.image_url = raw.image_url;
    } else {
      return { success: false, error: 'Invalid image URL.' };
    }
  }
  if (raw.is_available !== undefined) {
    if (typeof raw.is_available !== 'boolean') return { success: false, error: 'Invalid availability value.' };
    updateData.is_available = raw.is_available;
  }
  if (raw.is_veg !== undefined) {
    if (typeof raw.is_veg !== 'boolean') return { success: false, error: 'Invalid veg value.' };
    updateData.is_veg = raw.is_veg;
  }
  if (raw.tags !== undefined) {
    updateData.tags = sanitizeTags(raw.tags);
  }

  if (Object.keys(updateData).length === 0) {
    return { success: false, error: 'No valid fields to update.' };
  }

  const { data, error } = await supabaseAdmin
    .from('menu_items')
    .update(updateData)
    .eq('id', id)
    .select()
    .single();

  if (error) {
    logger.error('Failed to update menu item:', error);
    return { success: false, error: error.message };
  }

  revalidatePath('/admin/menu');
  revalidatePath('/');
  return { success: true, data: data ? { ...data, category: updates.category } : null };
}

export async function getCategories() {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  const { data, error } = await supabaseAdmin
    .from('categories')
    .select('*')
    .order('display_order', { ascending: true });

  if (error) {
    logger.error('Failed to fetch categories:', error);
    return { success: false, error: error.message };
  }

  return { success: true, data };
}

export async function toggleMenuItemFeatured(id: string, featured: boolean) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  if (!isValidMenuItemId(id)) return { success: false, error: 'Invalid menu item ID' };

  const { data: current, error: readError } = await supabaseAdmin
    .from('menu_items')
    .select('tags')
    .eq('id', id)
    .single();

  if (readError || !current) {
    logger.error('Failed to read menu item tags:', readError);
    return { success: false, error: readError?.message || 'Menu item not found' };
  }

  const existing = sanitizeTags(current.tags);
  const FEATURED_TAG = 'Most Ordered';
  const nextTags = featured
    ? Array.from(new Set([...existing, FEATURED_TAG]))
    : existing.filter((t) => t !== FEATURED_TAG);

  const { data, error } = await supabaseAdmin
    .from('menu_items')
    .update({ tags: nextTags })
    .eq('id', id)
    .select()
    .single();

  if (error) {
    logger.error('Failed to toggle featured item:', error);
    return { success: false, error: error.message };
  }

  revalidatePath('/admin/menu');
  revalidatePath('/');
  return { success: true, data };
}

export type CategoryRow = { id: string; name: string; display_order: number | null; is_active: boolean | null; created_at?: string };

function validateCategoryName(name: unknown): { ok: true; value: string } | { ok: false; error: string } {
  // NFC-normalize and strip zero-width characters so visually identical
  // names can't bypass the duplicate check.
  const cleaned = typeof name === 'string'
    ? name.normalize('NFC').replace(/[\u200B-\u200D\uFEFF]/g, '').trim()
    : '';
  if (!cleaned) return { ok: false, error: 'Category name is required.' };
  if (cleaned.length > 60) return { ok: false, error: 'Category name must be 60 characters or fewer.' };
  return { ok: true, value: cleaned };
}

function categoryNamesMatch(a: string, b: string): boolean {
  return a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase();
}

export async function createCategory(name: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  const check = validateCategoryName(name);
  if (!check.ok) return { success: false, error: check.error };

  const { data: existing, error: readError } = await supabaseAdmin
    .from('categories')
    .select('id, name, display_order');

  if (readError) {
    logger.error('Failed to read categories:', readError);
    return { success: false, error: readError.message };
  }

  const rows = (existing ?? []) as { name: string; display_order: number | null }[];
  if (rows.some((c) => categoryNamesMatch(c.name, check.value))) {
    return { success: false, error: 'Category already exists.' };
  }

  const maxOrder = rows.reduce((max, c) => Math.max(max, c.display_order ?? 0), 0);

  const { data, error } = await supabaseAdmin
    .from('categories')
    .insert([{ name: check.value, display_order: maxOrder + 1, is_active: true }])
    .select()
    .single();

  if (error) {
    logger.error('Failed to create category:', error);
    return { success: false, error: error.message };
  }

  revalidatePath('/admin/menu');
  revalidatePath('/');
  return { success: true, data };
}

export async function updateCategory(id: string, name: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(id)) return { success: false, error: 'Invalid category ID' };

  const check = validateCategoryName(name);
  if (!check.ok) return { success: false, error: check.error };

  const { data: existing, error: readError } = await supabaseAdmin
    .from('categories')
    .select('id, name, display_order');

  if (readError) {
    logger.error('Failed to read categories:', readError);
    return { success: false, error: readError.message };
  }

  const rows = (existing ?? []) as { id: string; name: string }[];
  if (rows.some((c) => c.id !== id && categoryNamesMatch(c.name, check.value))) {
    return { success: false, error: 'Category already exists.' };
  }

  const { data, error } = await supabaseAdmin
    .from('categories')
    .update({ name: check.value })
    .eq('id', id)
    .select()
    .single();

  if (error) {
    logger.error('Failed to rename category:', error);
    return { success: false, error: error.message };
  }

  revalidatePath('/admin/menu');
  revalidatePath('/');
  return { success: true, data };
}

export async function reorderCategory(id: string, direction: 'up' | 'down') {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(id)) return { success: false, error: 'Invalid category ID' };
  if (direction !== 'up' && direction !== 'down') return { success: false, error: 'Invalid direction' };

  const { data, error: readError } = await supabaseAdmin
    .from('categories')
    .select('id, name, display_order')
    .order('display_order', { ascending: true });

  if (readError) {
    logger.error('Failed to read categories:', readError);
    return { success: false, error: readError.message };
  }

  const rows = ((data ?? []) as { id: string; name: string; display_order: number | null }[]);
  const index = rows.findIndex((c) => c.id === id);
  if (index === -1) return { success: false, error: 'Category not found' };

  const swapIndex = direction === 'up' ? index - 1 : index + 1;
  if (swapIndex < 0 || swapIndex >= rows.length) return { success: true };

  const swapped = [...rows];
  swapped[index] = rows[swapIndex];
  swapped[swapIndex] = rows[index];

  // Renormalize 1..n in a SINGLE upsert — one atomic statement, so a failure
  // leaves both rows untouched (no half-applied swap / duplicate orders).
  // Also repairs pre-existing duplicate or tied display_order values.
  const payload = swapped.map((row, i) => ({ id: row.id, name: row.name, display_order: i + 1 }));
  const { data: updated, error: upsertError } = await supabaseAdmin
    .from('categories')
    .upsert(payload, { onConflict: 'id' })
    .select('id, display_order');

  if (upsertError) {
    logger.error('Failed to reorder categories:', upsertError);
    return { success: false, error: upsertError.message };
  }

  revalidatePath('/admin/menu');
  revalidatePath('/');
  return { success: true, data: updated };
}

export async function toggleCategoryActive(id: string, isActive: boolean) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(id)) return { success: false, error: 'Invalid category ID' };

  let tenant: Tenant;
  try {
    tenant = await requireTenant();
  } catch (err) {
    if (err instanceof TenantResolutionError) {
      return { success: false, error: 'Unknown restaurant' };
    }
    throw err;
  }

  const { error } = await tenantDb(tenant.id)
    .update('categories', { is_active: isActive })
    .eq('id', id);

  if (error) {
    logger.error('Failed to toggle category:', error);
    return { success: false, error: error.message };
  }

  revalidatePath('/admin/menu');
  revalidatePath('/');
  revalidateTag(`menu:${tenant.id}`, { expire: 0 });
  return { success: true };
}

export async function deleteCategory(id: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(id)) return { success: false, error: 'Invalid category ID' };

  const { error } = await supabaseAdmin
    .from('categories')
    .delete()
    .eq('id', id);

  if (error) {
    logger.error('Failed to delete category:', error);
    return { success: false, error: error.message };
  }

  revalidatePath('/admin/menu');
  revalidatePath('/');
  return { success: true };
}

export async function deleteMenuItem(id: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  if (!isValidMenuItemId(id)) return { success: false, error: 'Invalid menu item ID' };

  const { error } = await supabaseAdmin
    .from('menu_items')
    .delete()
    .eq('id', id);

  if (error) {
    logger.error('Failed to delete menu item:', error);
    return { success: false, error: error.message };
  }

  revalidatePath('/admin/menu');
  revalidatePath('/');
  return { success: true };
}

export async function uploadDishImage(formData: FormData) {
  try {
    const auth = await verifyAdminSession();
    if (!auth.success) return { success: false, error: auth.error };

    const file = formData.get('file') as File | null;
    if (!file || typeof file === 'string' || !file.arrayBuffer) {
      return { success: false, error: 'No file provided' };
    }

    const validTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/avif'];
    if (!file.type || !validTypes.includes(file.type)) {
      return { success: false, error: 'Invalid file type. Please upload an image (JPG, PNG, WebP).' };
    }

    if (file.size > 10 * 1024 * 1024) {
      return { success: false, error: 'Image too large. Max size is 10MB.' };
    }

    const fileNameVal = file.name || 'dish.jpg';
    const fileExt = (fileNameVal.split('.').pop() || '').toLowerCase();
    const allowedExtensions = ['jpg', 'jpeg', 'png', 'webp', 'avif'];
    if (!allowedExtensions.includes(fileExt)) {
      return { success: false, error: 'Invalid file extension. Please upload a JPG, PNG, WebP or AVIF image.' };
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // VC-6.4: trust the bytes, not the client's MIME type or filename. This
    // rejects PDFs, SVG/HTML polyglots and other non-raster payloads before
    // they can be stored and served from the public bucket.
    const detectedType = detectImageType(buffer);
    if (!detectedType) {
      return { success: false, error: 'Invalid image content. Please upload a real JPG, PNG, WebP or AVIF image.' };
    }
    const detectedExt = extensionForImageType(detectedType);

    const fileName = `${Math.random().toString(36).substring(2)}-${Date.now()}.${detectedExt}`;
    const filePath = `dishes/${fileName}`;

    const { error: uploadError } = await supabaseAdmin.storage
      .from('dish-images')
      .upload(filePath, buffer, {
        contentType: detectedType,
        cacheControl: '3600',
        upsert: false
      });

    if (uploadError) {
      logger.error('Storage upload error:', uploadError);
      return { success: false, error: uploadError.message };
    }

    const { data: { publicUrl } } = supabaseAdmin.storage
      .from('dish-images')
      .getPublicUrl(filePath);

    return { success: true, url: publicUrl };
  } catch (err) {
    const error = err as Error;
    logger.error('Unexpected upload error:', error);
    return { success: false, error: error.message || 'An unexpected error occurred during upload' };
  }
}

/** Path tenant for admin reads: slug tenant, null on apex, fail closed on a bad slug. */
async function adminReadTenant(): Promise<
  { ok: true; tenantId: string | null } | { ok: false }
> {
  const requestTenant = await getRequestTenant();
  if (requestTenant.kind === 'invalid') return { ok: false };
  return {
    ok: true,
    tenantId: requestTenant.kind === 'path' ? requestTenant.tenant.id : null,
  };
}

export async function getAdminOrderById(orderId: string): Promise<OrderRecord | null> {
  const auth = await verifyAdminSession();
  if (!auth.success) return null;
  if (!isValidUUID(orderId)) return null;

  const scope = await adminReadTenant();
  if (!scope.ok) return null;

  let queryBuilder = supabaseAdmin
    .from('orders')
    .select('*')
    .eq('id', orderId);

  if (scope.tenantId) {
    queryBuilder = queryBuilder.eq('restaurant_id', scope.tenantId);
  }

  const { data, error } = await queryBuilder.single();

  if (error || !data) return null;
  return toOrderRecord(data as OrderRow);
}

export async function getTodayCancelledOrders(): Promise<OrderRow[]> {
  const auth = await verifyAdminSession();
  if (!auth.success) return [];

  const scope = await adminReadTenant();
  if (!scope.ok) return [];

  const res = await readTodayCancelledOrders(scope.tenantId);
  return res.success ? (res.data ?? []) : [];
}

