import CheckoutPageClient from './CheckoutPageClient';
import {
  getCachedRestoCoordinatesFromDb,
  getTenantCoordinatesFromDb,
} from '@/lib/restoLocation';
import { getCachedDeliveryFeeConfig } from '@/lib/deliveryFeeConfig';
import { resolveRequestTenant } from '@/lib/tenant';

export const dynamic = 'force-dynamic';

export default async function CheckoutPage() {
  const tenant = await resolveRequestTenant().catch(() => null);

  // S1-02: the map origin is the order tenant's location; the cached
  // deployment coordinates are only the apex/bridge fallback.
  const tenantCoords = tenant
    ? await getTenantCoordinatesFromDb(tenant.id).catch(() => null)
    : null;

  const [restoCoords, feeConfig] = await Promise.all([
    tenantCoords ?? getCachedRestoCoordinatesFromDb().catch(() => null),
    getCachedDeliveryFeeConfig().catch(() => null),
  ]);
  return <CheckoutPageClient restoCoords={restoCoords} feeConfig={feeConfig} />;
}
