import CheckoutPageClient from './CheckoutPageClient';
import { getCachedRestoCoordinatesFromDb } from '@/lib/restoLocation';
import { getCachedDeliveryFeeConfig } from '@/lib/deliveryFeeConfig';

export const dynamic = 'force-dynamic';

export default async function CheckoutPage() {
  const [restoCoords, feeConfig] = await Promise.all([
    getCachedRestoCoordinatesFromDb().catch(() => null),
    getCachedDeliveryFeeConfig().catch(() => null),
  ]);
  return <CheckoutPageClient restoCoords={restoCoords} feeConfig={feeConfig} />;
}
