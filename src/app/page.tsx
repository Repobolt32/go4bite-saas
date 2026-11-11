import { Suspense } from 'react';
import { notFound } from 'next/navigation';
import HomeClient from '@/components/HomeClient';
import HomeSkeleton from '@/components/HomeSkeleton';
import { getHomeMenuData } from '@/lib/homeMenu';
import { requireTenant, resolveBridgeTenant, TenantResolutionError } from '@/lib/tenant';
import type { Tenant } from '@/lib/tenant';

export const dynamic = 'force-dynamic';

async function HomeData() {
  let tenant: Tenant;
  try {
    tenant = await requireTenant();
  } catch (err) {
    if (!(err instanceof TenantResolutionError)) throw err;
    // TODO(P6): apex dev/E2E bridge; delete with the slug cutover.
    const bridge = await resolveBridgeTenant();
    if (!bridge) notFound();
    tenant = bridge;
  }

  const initial = await getHomeMenuData(tenant.id);
  return <HomeClient initial={initial} />;
}

export default function Page() {
  return (
    <Suspense fallback={<HomeSkeleton />}>
      <HomeData />
    </Suspense>
  );
}
