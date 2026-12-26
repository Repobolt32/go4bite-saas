import CheckoutPageClient from './CheckoutPageClient';
import { getCachedRestoCoordinatesFromDb } from '@/lib/restoLocation';
import { getCachedTenantDeliveryFeeConfig } from '@/lib/deliveryFeeConfig';
import { resolveOrderTenant } from '@/lib/requestTenant';

export const dynamic = 'force-dynamic';

export default async function CheckoutPage() {
  // The map origin and the delivery rate both belong to the order tenant; an
  // unresolvable slug renders without them and checkout fails closed.
  let tenantId: string | null = null;
  try {
    tenantId = (await resolveOrderTenant())?.tenantId ?? null;
  } catch {
    tenantId = null;
  }

  const [restoCoords, feeConfig] = await Promise.all([
    getCachedRestoCoordinatesFromDb(tenantId).catch(() => null),
    tenantId
      ? getCachedTenantDeliveryFeeConfig(tenantId).catch(() => null)
      : Promise.resolve(null),
  ]);
  return <CheckoutPageClient tenantId={tenantId} restoCoords={restoCoords} feeConfig={feeConfig} />;
}
