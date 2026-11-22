import { requireTenantId } from '@/lib/tenant';
import { tenantDb } from '@/lib/tenantDb';
import { verifyAdminSession } from '@/lib/auth';
import { Database } from '@/types/database.types';
import OfferManager from '@/components/admin/OfferManager';

type OfferRow = Database['public']['Tables']['offers']['Row'];

export const dynamic = 'force-dynamic';

export default async function AdminOffersPage() {
  const auth = await verifyAdminSession();
  if (!auth.success) {
    return (
      <div className="p-8 bg-red-50 text-red-500 rounded-2xl border border-red-100">
        <h2 className="font-bold mb-2">Access Denied</h2>
        <p>You must be logged in as an admin to view this page.</p>
      </div>
    );
  }

  const tenantId = await requireTenantId();
  const { data: offers, error } = await tenantDb(tenantId)
    .select('offers')
    .order('created_at', { ascending: false })
    .overrideTypes<OfferRow[], { merge: false }>();

  if (error) {
    return (
      <div className="p-8 bg-red-50 text-red-500 rounded-2xl border border-red-100">
        <h2 className="font-bold mb-2">Error Loading Offers</h2>
        <p>{error.message}</p>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-heading text-3xl font-bold tracking-tight text-slate-900">Offers &amp; Promotions</h1>
        <p className="text-slate-500 font-medium tracking-wide">Manage discounts and free delivery offers for your customers.</p>
      </div>

      <OfferManager initialOffers={offers || []} />
    </div>
  );
}
