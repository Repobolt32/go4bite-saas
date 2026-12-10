import CheckoutPageClient from './CheckoutPageClient';
import { getCachedRestoCoordinatesFromDb } from '@/lib/restoLocation';
import { getCachedDeliveryFeeConfig } from '@/lib/deliveryFeeConfig';
import { getRequestTenant } from '@/lib/requestTenant';

export const dynamic = 'force-dynamic';

export default async function CheckoutPage() {
  // The map origin belongs to the order tenant; an unresolvable slug renders
  // without an origin and checkout then fails closed in createOrder.
  let tenantId: string | null = null;
  try {
    const requestTenant = await getRequestTenant();
    tenantId = requestTenant.kind === 'path' ? requestTenant.tenant.id : null;
  } catch {
    tenantId = null;
  }

  const [restoCoords, feeConfig] = await Promise.all([
    getCachedRestoCoordinatesFromDb(tenantId).catch(() => null),
    getCachedDeliveryFeeConfig().catch(() => null),
  ]);
  return <CheckoutPageClient restoCoords={restoCoords} feeConfig={feeConfig} />;
}
