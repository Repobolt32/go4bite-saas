import { Suspense } from 'react';
import { notFound } from 'next/navigation';
import HomeClient from '@/components/HomeClient';
import HomeSkeleton from '@/components/HomeSkeleton';
import { getHomeMenuData } from '@/lib/homeMenu';
import { getCachedRestoCoordinatesFromDb } from '@/lib/restoLocation';
import { getCachedTenantDeliveryFeeConfig } from '@/lib/deliveryFeeConfig';
import {
  getTenantSlugFromHeaders,
  requireTenant,
  resolveBridgeTenant,
  TenantResolutionError,
} from '@/lib/tenant';
import type { Tenant } from '@/lib/tenant';

export const dynamic = 'force-dynamic';

async function resolvePageTenant(): Promise<Tenant> {
  try {
    return await requireTenant();
  } catch (err) {
    if (!(err instanceof TenantResolutionError)) throw err;
    // The bridge is apex-only: a slugged path that failed resolution
    // (unknown/suspended tenant) must 404, not fall back to the deployment.
    if (await getTenantSlugFromHeaders()) notFound();
    // TODO(P6): apex dev/E2E bridge; delete with the slug cutover.
    const bridge = await resolveBridgeTenant();
    if (!bridge) notFound();
    return bridge;
  }
}

async function HomeData({ tenant }: { tenant: Tenant }) {
  const [initial, restoCoords, feeConfig] = await Promise.all([
    getHomeMenuData(tenant.id),
    getCachedRestoCoordinatesFromDb(tenant.id).catch(() => null),
    getCachedTenantDeliveryFeeConfig(tenant.id).catch(() => null),
  ]);
  return (
    <HomeClient
      tenantId={tenant.id}
      initial={initial}
      restoCoords={restoCoords}
      feeConfig={feeConfig}
    />
  );
}

export default async function Page() {
  // Resolve before streaming the Suspense shell so an unknown slug can answer
  // 404 at the HTTP level instead of a streamed 200 with not-found content.
  const tenant = await resolvePageTenant();
  return (
    <Suspense fallback={<HomeSkeleton />}>
      <HomeData tenant={tenant} />
    </Suspense>
  );
}
