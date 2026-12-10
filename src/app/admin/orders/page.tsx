import { supabaseAdmin } from '@/lib/supabaseAdmin';
import OwnerDashboardClient from '@/components/owner/OwnerDashboardClient';
import { toOrderRecord } from '@/types/orders';
import { Database } from '@/types/database.types';
import { sanitizeOrderSearchQuery, buildOrderSearchOrClause } from '@/lib/orderSearch';
import { requireAdminSession } from '@/lib/adminGuard';
import { getRequestTenant } from '@/lib/requestTenant';
import { Suspense } from 'react';

export const dynamic = 'force-dynamic';

export default async function AdminOrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  await requireAdminSession();

  const params = await searchParams;
  // Sanitize up-front: a query of only delimiters (e.g. "((") falls back to
  // the unfiltered list instead of a match-all ilike.%% clause.
  const cleanQuery = sanitizeOrderSearchQuery(params.q);

  let initialOrders: Database['public']['Tables']['orders']['Row'][] = [];

  // Owner reads are per tenant. A slug-routed dashboard only ever sees its own
  // orders; an unresolvable slug renders an empty list rather than leaking.
  const requestTenant = await getRequestTenant();
  const tenantId = requestTenant.kind === 'path' ? requestTenant.tenant.id : null;

  if (requestTenant.kind === 'invalid') {
    initialOrders = [];
  } else if (cleanQuery) {
    // Same clause the poll applies via getOrdersForOwner(): sanitized so
    // commas/parens in the input can't corrupt the PostgREST .or() filter.
    let queryBuilder = supabaseAdmin
      .from('orders')
      .select('*')
      .or(buildOrderSearchOrClause(cleanQuery));
    if (tenantId) queryBuilder = queryBuilder.eq('restaurant_id', tenantId);

    const { data: searchResults, error } = await queryBuilder
      .order('created_at', { ascending: false })
      .limit(50);

    initialOrders = searchResults || [];
    if (error) console.error('Search error:', error);
  } else {
    let queryBuilder = supabaseAdmin.from('orders').select('*');
    if (tenantId) queryBuilder = queryBuilder.eq('restaurant_id', tenantId);

    const { data: recentOrders } = await queryBuilder
      .order('created_at', { ascending: false })
      .limit(50);

    initialOrders = recentOrders || [];
  }

  // Spec D1: canonical delivery toggle lives in app_settings.
  const { data: appSettings } = await supabaseAdmin
    .from('app_settings')
    .select('delivery_enabled')
    .eq('id', 'global')
    .single();

  const onlineStatus = appSettings?.delivery_enabled ?? true;

  return (
    <div className="space-y-8">
      {/* Suspense boundary: OwnerDashboardClient reads ?q= via useSearchParams */}
      <Suspense>
        <OwnerDashboardClient
          initialOrders={(initialOrders ?? []).map(toOrderRecord)}
          initialOnlineStatus={onlineStatus}
        />
      </Suspense>
    </div>
  );
}
