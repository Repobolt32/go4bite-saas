import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { toOrderRecord, type OrderRecord } from '@/types/orders';
import CancelledOrdersClient from '@/components/admin/CancelledOrdersClient';
import { requireAdminSession } from '@/lib/adminGuard';
import { resolveRequestTenant } from '@/lib/tenant';

export const dynamic = 'force-dynamic';

export async function getCancelledOrdersPageData(): Promise<{
  orders: OrderRecord[];
  returnMap: Record<string, { order_id: string; status: string; handed_back_at: string | null }>;
}> {
  // S1-02: an unresolvable tenant sees no orders; a resolved one only its own.
  const tenant = await resolveRequestTenant().catch(() => null);
  if (!tenant) return { orders: [], returnMap: {} };

  const cancelledOrdersRes = await supabaseAdmin
    .from('orders')
    .select('*')
    .eq('restaurant_id', tenant.id)
    .eq('order_status', 'cancelled')
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
    .limit(100);

  if (cancelledOrdersRes.error) {
    console.error('Error fetching cancelled orders:', cancelledOrdersRes.error);
  }

  const normalizedOrders = (cancelledOrdersRes.data || []).map(toOrderRecord);
  const orderIds = normalizedOrders.map((order) => order.id);

  const returnStatus = orderIds.length > 0
    ? await supabaseAdmin
        .from('order_returns')
        .select('order_id, status, handed_back_at')
        .in('order_id', orderIds)
    : { data: [] as Array<{ order_id: string; status: string; handed_back_at: string | null }>, error: null };

  if (returnStatus.error) {
    console.error('Error fetching return statuses:', returnStatus.error);
  }

  const returnMap = Object.fromEntries(
    ((returnStatus.data as Array<{ order_id: string; status: string; handed_back_at: string | null }> | null) ?? []).map((r) => [r.order_id, r])
  );

  return { orders: normalizedOrders, returnMap };
}

export default async function AdminCancelledOrdersPage() {
  await requireAdminSession();

  const { orders, returnMap } = await getCancelledOrdersPageData();

  return (
    <div className="space-y-8">
      <CancelledOrdersClient initialOrders={orders} returnMap={returnMap} />
    </div>
  );
}
