import { supabaseAdmin } from '@/lib/supabaseAdmin';
import OwnerDashboardClient from '@/components/owner/OwnerDashboardClient';
import { toOrderRecord } from '@/types/orders';
import { Database } from '@/types/database.types';
import { sanitizeOrderSearchQuery, buildOrderSearchOrClause } from '@/lib/orderSearch';
import { requireAdminSession } from '@/lib/adminGuard';
import { getRequestTenant, type RequestTenant } from '@/lib/requestTenant';
import { Suspense } from 'react';

export const dynamic = 'force-dynamic';

async function fetchInitialOrders(
  requestTenant: RequestTenant,
  tenantId: string | null,
  cleanQuery: string,
): Promise<Database['public']['Tables']['orders']['Row'][]> {
  // Owner reads are per tenant. A slug-routed dashboard only ever sees its own
  // orders; an unresolvable slug renders an empty list rather than leaking.
  if (requestTenant.kind === 'invalid') return [];

  // Same clause the poll applies via getOrdersForOwner(): sanitized so
  // commas/parens in the input can't corrupt the PostgREST .or() filter.
  let queryBuilder = supabaseAdmin.from('orders').select('*');
  if (tenantId) queryBuilder = queryBuilder.eq('restaurant_id', tenantId);
  if (cleanQuery) {
    queryBuilder = queryBuilder.or(buildOrderSearchOrClause(cleanQuery));
  }

  const { data, error } = await queryBuilder
    .order('created_at', { ascending: false })
    .limit(50);

  if (cleanQuery && error) console.error('Search error:', error);
  return data || [];
}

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

  // Spec D1: canonical delivery toggle lives in app_settings. Start it
  // concurrently with tenant resolution and the orders query after auth.
  const appSettingsPromise = Promise.resolve(
    supabaseAdmin
      .from('app_settings')
      .select('delivery_enabled')
      .eq('id', 'global')
      .single(),
  ).catch(() => undefined);

  const requestTenant = await getRequestTenant();
  const tenantId = requestTenant.kind === 'path' ? requestTenant.tenant.id : null;

  const initialOrdersPromise = fetchInitialOrders(requestTenant, tenantId, cleanQuery);
  initialOrdersPromise.catch(() => undefined);

  const initialOrders = await initialOrdersPromise;
  const appSettingsResult = await appSettingsPromise;

  const onlineStatus = appSettingsResult?.data?.delivery_enabled ?? true;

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
