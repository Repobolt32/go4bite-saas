import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { toOrderRecord } from '@/types/orders';
import CancelledOrdersClient from '@/components/admin/CancelledOrdersClient';

export const dynamic = 'force-dynamic';

export default async function AdminCancelledOrdersPage() {
  const [cancelledOrdersRes, returnStatus] = await Promise.all([
    supabaseAdmin.from('orders').select('*').eq('order_status', 'cancelled').is('deleted_at', null).order('created_at', { ascending: false }),
    supabaseAdmin.from('order_returns').select('order_id, status, handed_back_at'),
  ]);

  if (cancelledOrdersRes.error) {
    console.error('Error fetching cancelled orders:', cancelledOrdersRes.error);
  }

  if (returnStatus.error) {
    console.error('Error fetching return statuses:', returnStatus.error);
  }

  const normalizedOrders = (cancelledOrdersRes.data || []).map(toOrderRecord);
  const returnMap = Object.fromEntries(
    ((returnStatus.data as Array<{ order_id: string; status: string; handed_back_at: string | null }> | null) ?? []).map((r) => [r.order_id, r])
  );

  return (
    <div className="space-y-8">
      <CancelledOrdersClient initialOrders={normalizedOrders} returnMap={returnMap} />
    </div>
  );
}
