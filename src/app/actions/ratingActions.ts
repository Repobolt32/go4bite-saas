'use server';

import { tenantDb, type TenantInsert } from '@/lib/tenantDb';
import { verifyCustomerSession, verifyAdminSession } from '@/lib/auth';
import { customerSessionAllowsOrder } from '@/lib/customerSession';
import { revalidatePath } from 'next/cache';
import { logger } from '@/lib/logger';
import { isValidUUID } from '@/lib/validation';
import { headers } from 'next/headers';
import { getClientIp } from '@/lib/clientIp';
import { rateLimit } from '@/lib/rateLimit';
import { getRequestTenant, resolveOrderTenant } from '@/lib/requestTenant';
import { normalizeOrderItems } from '@/types/orders';
import type { Json } from '@/types/database.types';
import type {
  DishRatingInput,
  DishRatingsMap,
  DishRatingBreakdownRow,
} from '@/types/ratings';

const DEFAULT_RATING_THRESHOLD = 3;
const MIN_RATING_THRESHOLD = 1;
const MAX_RATING_THRESHOLD = 50;

interface OrderTenantRow {
  id: string;
  order_status: string;
  customer_phone: string | null;
  items: Json | null;
  payment_status: string | null;
  refund_status: string | null;
}

interface DishRatingStatRow {
  menu_item_id: string | null;
  average: number | string;
  rating_count: number | string;
}

function sanitizeComment(str: string): string {
  return str.trim().replace(/</g, '＜').replace(/>/g, '＞').replace(/&/g, '＆');
}

function clampRatingThreshold(value: unknown): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return DEFAULT_RATING_THRESHOLD;
  return Math.min(
    MAX_RATING_THRESHOLD,
    Math.max(MIN_RATING_THRESHOLD, Math.round(numeric))
  );
}

/**
 * Customer requests resolve their tenant from the path (apex requests may use
 * the deployment bridge, matching order creation). Invalid slugs and missing
 * tenants fail closed: ratings are never read or written without a tenant.
 */
async function resolveCustomerTenantId(): Promise<string | null> {
  try {
    return (await resolveOrderTenant())?.tenantId ?? null;
  } catch (err) {
    logger.error('[ratings] tenant resolution failed:', err);
    return null;
  }
}

/**
 * Owner requests are path-tenant only (like other admin actions); an apex
 * request with no tenant fails closed instead of borrowing another tenant.
 */
async function resolveAdminPathTenantId(): Promise<string | null> {
  const requestTenant = await getRequestTenant();
  return requestTenant.kind === 'path' ? requestTenant.tenant.id : null;
}

/** Tenant-scoped display threshold, clamped to the DB-allowed 1..50 range. */
async function readTenantRatingThreshold(tenantId: string): Promise<number> {
  const { data, error } = await tenantDb(tenantId)
    .select('restaurant_settings_v2', 'rating_display_threshold')
    .maybeSingle();
  if (error) {
    logger.error('[ratings] threshold read failed:', error);
    return DEFAULT_RATING_THRESHOLD;
  }
  const row = data as { rating_display_threshold?: unknown } | null;
  return clampRatingThreshold(row?.rating_display_threshold);
}

async function fetchDishRatingStats(
  tenantId: string,
  threshold: number
): Promise<{ rows: DishRatingStatRow[] } | { error: string }> {
  const { data, error } = await tenantDb(tenantId).rpc('get_dish_rating_stats', {
    p_min_count: threshold,
  });
  if (error) return { error: error.message };
  return { rows: (data ?? []) as DishRatingStatRow[] };
}

export async function submitDishRatings(
  orderId: string,
  ratings: DishRatingInput[]
): Promise<{ success: boolean; error?: string }> {
  try {
    if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order.' };
    const ip = getClientIp(await headers());
    if (!rateLimit(`dish_rating_submit_${ip}`, 20).allowed) {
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

    const tenantId = await resolveCustomerTenantId();
    if (!tenantId) return { success: false, error: 'Unknown restaurant.' };

    // Tenant-scoped read: another tenant's order id resolves as not found.
    const { data: orderData, error: orderError } = await tenantDb(tenantId)
      .select('orders', 'id, order_status, customer_phone, items, payment_status, refund_status')
      .eq('id', orderId)
      .maybeSingle();
    const order = (orderData ?? null) as OrderTenantRow | null;

    if (orderError || !order) return { success: false, error: 'Order not found.' };
    if (!customerSessionAllowsOrder(auth.session, orderId, order.customer_phone ?? '')) {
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

    // The dish must also belong to this tenant's menu, not just the snapshot.
    const ratedItemIds = ratings.map((r) => r.menuItemId);
    const { data: menuRows, error: menuError } = await tenantDb(tenantId)
      .select('menu_items', 'id')
      .in('id', ratedItemIds);
    if (menuError) {
      logger.error('[submitDishRatings] menu item lookup failed:', menuError);
      return { success: false, error: 'Could not verify dishes.' };
    }
    const tenantItemIds = new Set(
      ((menuRows ?? []) as unknown as Array<{ id: string }>).map((row) => row.id)
    );
    for (const r of ratings) {
      if (!tenantItemIds.has(r.menuItemId)) {
        return { success: false, error: 'You can only rate dishes from this order.' };
      }
    }

    const rows = ratings.map((r) => ({
      order_id: orderId,
      menu_item_id: r.menuItemId,
      restaurant_id: tenantId,
      rating: r.rating,
      comment: r.comment && r.comment.trim() ? sanitizeComment(r.comment) : null,
    }));

    const { error } = await tenantDb(tenantId).upsert(
      'dish_ratings',
      rows,
      'order_id,menu_item_id'
    );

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
    const ip = getClientIp(await headers());
    if (!rateLimit(`dish_rating_read_${ip}`, 60).allowed) {
      return { success: false, error: 'Too many requests — slow down.' };
    }
    const auth = await verifyCustomerSession();
    if (!auth.success || !auth.session) return { success: false, error: 'Unauthorized' };

    const tenantId = await resolveCustomerTenantId();
    if (!tenantId) return { success: false, error: 'Unknown restaurant.' };

    const { data: orderData } = await tenantDb(tenantId)
      .select('orders', 'id, customer_phone')
      .eq('id', orderId)
      .maybeSingle();
    const order = (orderData ?? null) as { id: string; customer_phone: string | null } | null;
    if (
      !order ||
      !customerSessionAllowsOrder(auth.session, orderId, order.customer_phone ?? '')
    ) {
      return { success: false, error: 'Unauthorized' };
    }

    const { data, error } = await tenantDb(tenantId)
      .select('dish_ratings', 'menu_item_id, rating, comment')
      .eq('order_id', orderId);
    if (error) return { success: false, error: error.message };

    const rows = (data ?? []) as unknown as Array<{
      menu_item_id: string | null;
      rating: number;
      comment: string | null;
    }>;
    const mapped: DishRatingInput[] = rows
      .filter((r) => r.menu_item_id)
      .map((r) => ({
        menuItemId: r.menu_item_id as string,
        rating: r.rating,
        comment: r.comment ?? undefined,
      }));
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
    const ip = getClientIp(await headers());
    if (!rateLimit(`dish_ratings_${ip}`, 30).allowed) {
      return { success: false, error: 'Too many requests — slow down.' };
    }

    const tenantId = await resolveCustomerTenantId();
    if (!tenantId) return { success: false, error: 'Unknown restaurant' };

    const threshold = await readTenantRatingThreshold(tenantId);
    const result = await fetchDishRatingStats(tenantId, threshold);
    if ('error' in result) return { success: false, error: result.error };

    const ratings: DishRatingsMap = {};
    for (const row of result.rows) {
      if (!row.menu_item_id) continue;
      ratings[row.menu_item_id] = {
        average: Number(row.average),
        count: Number(row.rating_count),
      };
    }
    return { success: true, data: { threshold, ratings } };
  } catch (err) {
    logger.error('[getDishRatingSummary] CRITICAL:', err);
    return { success: false, error: 'Internal Server Error' };
  }
}

export async function getDishRatingBreakdown(): Promise<{
  success: boolean;
  data?: DishRatingBreakdownRow[];
  threshold?: number;
  error?: string;
}> {
  try {
    const auth = await verifyAdminSession();
    if (!auth.success) return { success: false, error: auth.error };

    const tenantId = await resolveAdminPathTenantId();
    if (!tenantId) return { success: false, error: 'Unknown restaurant' };

    const threshold = await readTenantRatingThreshold(tenantId);
    const result = await fetchDishRatingStats(tenantId, threshold);
    if ('error' in result) return { success: false, error: result.error };

    const { data: itemData, error: itemError } = await tenantDb(tenantId)
      .select('menu_items', 'id, name');
    if (itemError) return { success: false, error: itemError.message };

    const nameMap = new Map(
      ((itemData ?? []) as unknown as Array<{ id: string; name: string }>).map((item) => [
        item.id,
        item.name,
      ])
    );

    const rows: DishRatingBreakdownRow[] = result.rows
      .filter((row) => typeof row.menu_item_id === 'string')
      .map((row) => {
        const menuItemId = row.menu_item_id as string;
        return {
          menuItemId,
          menuItemName: nameMap.get(menuItemId) ?? null,
          average: Number(row.average),
          count: Number(row.rating_count),
        };
      });
    rows.sort((a, b) => b.count - a.count);
    return { success: true, data: rows, threshold };
  } catch (err) {
    logger.error('[getDishRatingBreakdown] CRITICAL:', err);
    return { success: false, error: 'Internal Server Error' };
  }
}

/**
 * Tenant-scoped rating display threshold write. The old global app_settings
 * value is no longer the source of truth for ratings; each tenant owns its
 * own threshold on restaurant_settings_v2 (1..50).
 */
export async function updateRatingDisplayThreshold(
  threshold: number
): Promise<{ success: boolean; error?: string }> {
  try {
    const auth = await verifyAdminSession();
    if (!auth.success) return { success: false, error: auth.error };
    if (
      typeof threshold !== 'number' ||
      !Number.isInteger(threshold) ||
      threshold < MIN_RATING_THRESHOLD ||
      threshold > MAX_RATING_THRESHOLD
    ) {
      return {
        success: false,
        error: 'Rating threshold must be a whole number between 1 and 50.',
      };
    }

    const tenantId = await resolveAdminPathTenantId();
    if (!tenantId) return { success: false, error: 'Unknown restaurant' };

    const { error } = await tenantDb(tenantId).upsert(
      'restaurant_settings_v2',
      {
        restaurant_id: tenantId,
        rating_display_threshold: threshold,
        updated_at: new Date().toISOString(),
      } as unknown as TenantInsert<'restaurant_settings_v2'>,
      'restaurant_id'
    );
    if (error) {
      logger.error('[updateRatingDisplayThreshold] upsert failed:', error);
      return { success: false, error: 'Could not save rating threshold.' };
    }

    revalidatePath('/admin/menu');
    revalidatePath('/');
    return { success: true };
  } catch (err) {
    logger.error('[updateRatingDisplayThreshold] CRITICAL:', err);
    return { success: false, error: 'Internal Server Error' };
  }
}
