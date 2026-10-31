import type { CustomerSession } from '@/lib/auth';

/**
 * VC-2.5: an order capability is the orderId inside the signed session. The
 * phone comparison is only meaningful when ownership was proven; guest
 * sessions authenticate by unguessable order id alone.
 */
export function customerSessionAllowsOrder(
  session: CustomerSession,
  orderId: string,
  orderPhone: string
): boolean {
  if (!(session.orderIds ?? []).includes(orderId)) return false;
  return !session.phoneVerified || session.phone === orderPhone;
}
