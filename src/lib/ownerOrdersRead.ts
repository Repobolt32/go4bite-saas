import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { sanitizeOrderSearchQuery, buildOrderSearchOrClause } from '@/lib/orderSearch';
import type { OrderRow } from '@/types/orders';

export interface ReadOwnerOrdersOptions {
  statusFilter?: string;
  query?: string;
  updatedSince?: string;
}

export interface ReadOwnerOrdersResult {
  success: boolean;
  data?: OrderRow[];
  error?: string;
}

/**
 * Shared server-side reader for the owner order list.
 * Used by both `GET /api/admin/orders` and the `getOrdersForOwner` action.
 * `tenantId === null` is the apex deployment bridge.
 */
export async function readOwnerOrders(
  tenantId: string | null,
  options: ReadOwnerOrdersOptions = {},
): Promise<ReadOwnerOrdersResult> {
  let queryBuilder = supabaseAdmin
    .from('orders')
    .select('*')
    .is('deleted_at', null);
  if (tenantId) {
    queryBuilder = queryBuilder.eq('restaurant_id', tenantId);
  }

  queryBuilder = queryBuilder.order('created_at', { ascending: false }).limit(50);

  if (options.statusFilter) {
    queryBuilder = queryBuilder.eq('order_status', options.statusFilter);
  }

  if (options.updatedSince && Number.isFinite(Date.parse(options.updatedSince))) {
    queryBuilder = queryBuilder.gte('updated_at', options.updatedSince);
  }

  // Owner-dashboard search (?q=): same filter the page applies to
  // initialOrders, so the 15s poll no longer clobbers a filtered view.
  const cleanQuery = sanitizeOrderSearchQuery(options.query);
  if (cleanQuery) {
    queryBuilder = queryBuilder.or(buildOrderSearchOrClause(cleanQuery));
  }

  // Demo: 30-second grace period filter for confirmed orders (can be changed to 15s/30s later)
  if (options.statusFilter === 'confirmed') {
    const thirtySecondsAgo = new Date(Date.now() - 30000).toISOString();
    queryBuilder = queryBuilder.lte('created_at', thirtySecondsAgo);
  }

  const { data, error } = await queryBuilder;
  if (error) return { success: false, error: error.message };
  return { success: true, data: (data ?? []) as OrderRow[] };
}
