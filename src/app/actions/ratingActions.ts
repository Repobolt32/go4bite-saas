'use server';

import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { tenantDb } from '@/lib/tenantDb';
import { requireTenantId } from '@/lib/tenant';
import { verifyCustomerSession, verifyAdminSession } from '@/lib/auth';
import { customerSessionAllowsOrder } from '@/lib/customerSession';
import { revalidatePath } from 'next/cache';
import { logger } from '@/lib/logger';
import { isValidUUID } from '@/lib/validation';
import { headers } from 'next/headers';
import { getClientIp } from '@/lib/clientIp';
import { rateLimit } from '@/lib/rateLimit';
import { normalizeOrderItems } from '@/types/orders';
import type {
  DishRatingInput,
  DishRatingsMap,
  DishRatingBreakdownRow,
  DishRatingRecent,
} from '@/types/ratings';

const DEFAULT_RATING_THRESHOLD = 3;
const RATINGS_PAGE_SIZE = 1000;
const MAX_RATING_PAGES = 100;

function sanitizeComment(str: string): string {
  return str.trim().replace(/</g, '＜').replace(/>/g, '＞').replace(/&/g, '＆');
}

/** Tenant identity comes only from the request path (proxy-stamped header). */
async function tenantIdOrNull(): Promise<string | null> {
  try {
    return await requireTenantId();
  } catch (err) {
    logger.error('[ratingActions] tenant resolution failed:', err);
    return null;
  }
}

export async function submitDishRatings(
  orderId: string,
  ratings: DishRatingInput[]
): Promise<{ success: boolean; error?: string }> {
  try {
    if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order.' };
    const tenantId = await tenantIdOrNull();
    if (!tenantId) return { success: false, error: 'Restaurant unavailable.' };
    const ip = getClientIp(await headers());
    if (!rateLimit(`dish_rating_submit_${ip}:t:${tenantId}`, 20).allowed) {
      return { success: false, error: 'Too many requests — slow down.' };
    }
    if (!Array.isArray(ratings) || ratings.length === 0) {
      return { success: false, error: 'No ratings submitted.' };
    }
    for (const r of ratings) {
      if (!r || !isValidUUID(r.menuItemId)) return { success: false, error: 'Invalid dish.' };
      if (!Number.isInteger(r.rating) || r.rating < 1 || r.rating > 5) {
        return { success: false, error: 'Rating must be between 1 and 5 stars.' };
      }
      if (r.comment != null && (typeof r.comment !== 'string' || r.comment.length > 500)) {
        return { success: false, error: 'Comment must be 500 characters or fewer.' };
      }
    }
    if (new Set(ratings.map((r) => r.menuItemId)).size !== ratings.length) {
      return { success: false, error: 'Each dish can be rated only once per submission.' };
    }

    const auth = await verifyCustomerSession();
    if (!auth.success || !auth.session) {
      return { success: false, error: 'Not authorized to rate this order.' };
    }

    const { data: order, error: orderError } = await tenantDb(tenantId)
      .select('orders', 'id, order_status, customer_phone, items, payment_status, refund_status')
      .eq('id', orderId)
      .single();

    if (orderError || !order) return { success: false, error: 'Order not found.' };
    if (!customerSessionAllowsOrder(auth.session, orderId, order.customer_phone)) {
      return { success: false, error: 'Not authorized to rate this order.' };
    }
    if (order.order_status !== 'delivered') {
      return { success: false, error: 'You can rate dishes only after delivery.' };
    }

    // VC-5.6: reputation must reflect money actually kept. A delivered order
    // that was later refunded (or has a refund in flight) earns no score.
    const refundState = (order.refund_status ?? 'none').toLowerCase();
    const paymentState = (order.payment_status ?? '').toLowerCase();
    if (
      refundState === 'refunded' ||
      refundState === 'pending' ||
      paymentState === 'refunded' ||
      paymentState === 'requires_refund'
    ) {
      return {
        success: false,
        error: 'You can rate dishes only for a completed, non-refunded order.',
      };
    }

    const orderedItemIds = new Set(
      normalizeOrderItems(order.items)
        .map((i) => i.id)
        .filter((id): id is string => typeof id === 'string')
    );
    for (const r of ratings) {
      if (!orderedItemIds.has(r.menuItemId)) {
        return { success: false, error: 'You can only rate dishes from this order.' };
      }
    }

    const rows = ratings.map((r) => ({
      order_id: orderId,
      menu_item_id: r.menuItemId,
      rating: r.rating,
      comment: r.comment && r.comment.trim() ? sanitizeComment(r.comment) : null,
    }));

    const { error } = await tenantDb(tenantId).upsert('dish_ratings', rows, 'order_id,menu_item_id');

    if (error) {
      logger.error('[submitDishRatings] upsert failed:', error);
      return { success: false, error: 'Could not save your rating.' };
    }

    revalidatePath(`/track/order/${orderId}`);
    revalidatePath('/');
    revalidatePath('/admin/menu');
    return { success: true };
  } catch (err) {
    logger.error('[submitDishRatings] CRITICAL:', err);
    return { success: false, error: 'Internal Server Error' };
  }
}

export async function getOrderRatings(
  orderId: string
): Promise<{ success: boolean; data?: DishRatingInput[]; error?: string }> {
  try {
    if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order.' };
    const tenantId = await tenantIdOrNull();
    if (!tenantId) return { success: false, error: 'Restaurant unavailable.' };
    const ip = getClientIp(await headers());
    if (!rateLimit(`dish_rating_read_${ip}:t:${tenantId}`, 60).allowed) {
      return { success: false, error: 'Too many requests — slow down.' };
    }
    const auth = await verifyCustomerSession();
    if (!auth.success || !auth.session) return { success: false, error: 'Unauthorized' };

    const { data: order } = await tenantDb(tenantId)
      .select('orders', 'id, customer_phone').eq('id', orderId).single();
    if (!order || !customerSessionAllowsOrder(auth.session, orderId, order.customer_phone)) {
      return { success: false, error: 'Unauthorized' };
    }

    const { data, error } = await tenantDb(tenantId)
      .select('dish_ratings', 'menu_item_id, rating, comment').eq('order_id', orderId);
    if (error) return { success: false, error: error.message };

    const mapped: DishRatingInput[] = (data ?? [])
      .filter((r) => r.menu_item_id)
      .map((r) => ({ menuItemId: r.menu_item_id as string, rating: r.rating, comment: r.comment ?? undefined }));
    return { success: true, data: mapped };
  } catch (err) {
    logger.error('[getOrderRatings] CRITICAL:', err);
    return { success: false, error: 'Internal Server Error' };
  }
}

export async function getDishRatingSummary(): Promise<{
  success: boolean; data?: { threshold: number; ratings: DishRatingsMap }; error?: string;
}> {
  try {
    const tenantId = await tenantIdOrNull();
    if (!tenantId) return { success: false, error: 'Restaurant unavailable.' };
    const ip = getClientIp(await headers());
    if (!rateLimit(`dish_ratings_${ip}:t:${tenantId}`, 30).allowed) {
      return { success: false, error: 'Too many requests — slow down.' };
    }

    const { data: settings } = await supabaseAdmin
      .from('app_settings').select('rating_display_threshold').eq('id', 'global').single();
    const threshold = Number(settings?.rating_display_threshold ?? DEFAULT_RATING_THRESHOLD);

    const scoped = tenantDb(tenantId);
    const pageRows: { menu_item_id: string | null; rating: number }[] = [];
    for (let page = 0; page < MAX_RATING_PAGES; page++) {
      const offset = page * RATINGS_PAGE_SIZE;
      const { data, error } = await scoped
        .select('dish_ratings', 'menu_item_id, rating')
        .range(offset, offset + RATINGS_PAGE_SIZE - 1);
      if (error) return { success: false, error: error.message };
      const batch = data ?? [];
      pageRows.push(...batch);
      if (batch.length < RATINGS_PAGE_SIZE) break;
    }

    const agg = new Map<string, { sum: number; count: number }>();
    for (const r of pageRows) {
      if (!r.menu_item_id) continue;
      const cur = agg.get(r.menu_item_id) ?? { sum: 0, count: 0 };
      cur.sum += r.rating;
      cur.count += 1;
      agg.set(r.menu_item_id, cur);
    }

    const ratings: DishRatingsMap = {};
    for (const [menuItemId, v] of agg) {
      if (v.count < threshold) continue;
      ratings[menuItemId] = { average: Math.round((v.sum / v.count) * 10) / 10, count: v.count };
    }
    return { success: true, data: { threshold, ratings } };
  } catch (err) {
    logger.error('[getDishRatingSummary] CRITICAL:', err);
    return { success: false, error: 'Internal Server Error' };
  }
}

export async function getDishRatingBreakdown(): Promise<{
  success: boolean; data?: DishRatingBreakdownRow[]; error?: string;
}> {
  try {
    const auth = await verifyAdminSession();
    if (!auth.success) return { success: false, error: auth.error };

    const tenantId = await tenantIdOrNull();
    if (!tenantId) return { success: false, error: 'Restaurant unavailable.' };

    const scoped = tenantDb(tenantId);
    const pageRows: { menu_item_id: string | null; rating: number; comment: string | null; created_at: string }[] = [];
    for (let page = 0; page < MAX_RATING_PAGES; page++) {
      const offset = page * RATINGS_PAGE_SIZE;
      const { data, error } = await scoped
        .select('dish_ratings', 'menu_item_id, rating, comment, created_at')
        .range(offset, offset + RATINGS_PAGE_SIZE - 1);
      if (error) return { success: false, error: error.message };
      const batch = data ?? [];
      pageRows.push(...batch);
      if (batch.length < RATINGS_PAGE_SIZE) break;
    }

    const { data: items } = await scoped.select('menu_items', 'id, name');
    const nameMap = new Map((items ?? []).map((i) => [i.id, i.name]));

    const groups = new Map<string, { sum: number; count: number; recent: DishRatingRecent[] }>();
    for (const r of pageRows) {
      const key = r.menu_item_id ?? '';
      const g = groups.get(key) ?? { sum: 0, count: 0, recent: [] };
      g.sum += r.rating;
      g.count += 1;
      g.recent.push({ rating: r.rating, comment: r.comment, created_at: r.created_at });
      groups.set(key, g);
    }

    const rows: DishRatingBreakdownRow[] = [];
    for (const [menuItemId, g] of groups) {
      g.recent.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
      rows.push({
        menuItemId,
        menuItemName: menuItemId ? (nameMap.get(menuItemId) ?? null) : null,
        average: Math.round((g.sum / g.count) * 10) / 10,
        count: g.count,
        recent: g.recent.slice(0, 3),
      });
    }
    rows.sort((a, b) => b.count - a.count);
    return { success: true, data: rows };
  } catch (err) {
    logger.error('[getDishRatingBreakdown] CRITICAL:', err);
    return { success: false, error: 'Internal Server Error' };
  }
}

