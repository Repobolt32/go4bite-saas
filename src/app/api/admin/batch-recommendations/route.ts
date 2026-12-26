import { handleAdminRead } from '@/lib/adminReadRoute';
import { readBatchRecommendations } from '@/lib/ownerAdvisoriesRead';

export const dynamic = 'force-dynamic';

export async function GET() {
  return handleAdminRead(
    'GET /api/admin/batch-recommendations',
    'Failed to load batch recommendations',
    async ({ tenantId }) => {
      const res = await readBatchRecommendations(tenantId);
      return { success: res.success, data: res.data ?? [], error: res.error };
    },
  );
}
