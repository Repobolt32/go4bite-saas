import { NextRequest } from 'next/server';
import { handleAdminRead } from '@/lib/adminReadRoute';
import { readOwnerOrders } from '@/lib/ownerOrdersRead';
import { readCancelledOrders } from '@/lib/cancelledOrdersRead';
import { readCompletedOrders } from '@/lib/completedOrdersRead';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const { searchParams } = req.nextUrl;
  const view = searchParams.get('view');

  if (view === 'cancelled') {
    const todayParam = searchParams.get('today');
    return handleAdminRead(
      'GET /api/admin/orders',
      'Failed to load orders',
      ({ tenantId }) =>
        readCancelledOrders(tenantId, {
          // The Cancelled section search stays separate from All Orders ?q=.
          query: searchParams.get('cancelled_q') || undefined,
          page: searchParams.get('page') ?? undefined,
          order: searchParams.get('order') ?? undefined,
          orderId: searchParams.get('orderId') ?? undefined,
          today: todayParam === '1' || todayParam === 'true' ? true : undefined,
        }),
    );
  }

  if (view === 'completed' || view === 'all') {
    return handleAdminRead(
      'GET /api/admin/orders',
      'Failed to load orders',
      ({ tenantId }) =>
        readCompletedOrders(tenantId, {
          query: searchParams.get('q') || undefined,
          page: searchParams.get('page') ?? undefined,
          start: searchParams.get('start') ?? undefined,
          end: searchParams.get('end') ?? undefined,
        }),
    );
  }

  const statusFilter = searchParams.get('status') || undefined;
  const query = searchParams.get('q') || undefined;
  const updatedSince = searchParams.get('since') || undefined;

  return handleAdminRead('GET /api/admin/orders', 'Failed to load orders', ({ tenantId }) =>
    readOwnerOrders(tenantId, { statusFilter, query, updatedSince }),
  );
}
