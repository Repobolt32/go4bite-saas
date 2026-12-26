import { NextRequest } from 'next/server';
import { handleAdminRead } from '@/lib/adminReadRoute';
import { readOwnerOrders } from '@/lib/ownerOrdersRead';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const { searchParams } = req.nextUrl;
  const statusFilter = searchParams.get('status') || undefined;
  const query = searchParams.get('q') || undefined;
  const updatedSince = searchParams.get('since') || undefined;

  return handleAdminRead('GET /api/admin/orders', 'Failed to load orders', ({ tenantId }) =>
    readOwnerOrders(tenantId, { statusFilter, query, updatedSince }),
  );
}
