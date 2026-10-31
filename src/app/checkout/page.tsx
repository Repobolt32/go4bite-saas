import CheckoutPageClient from './CheckoutPageClient';
import { getRestoCoordinatesFromDb } from '@/lib/restoLocation';
import { getDeliveryFeeConfig } from '@/lib/deliveryFeeConfig';

export const dynamic = 'force-dynamic';

export default async function CheckoutPage() {
  const [restoCoords, feeConfig] = await Promise.all([
    getRestoCoordinatesFromDb().catch(() => null),
    getDeliveryFeeConfig().catch(() => null),
  ]);
  return <CheckoutPageClient restoCoords={restoCoords} feeConfig={feeConfig} />;
}
