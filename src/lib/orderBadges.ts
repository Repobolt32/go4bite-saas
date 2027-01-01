export interface PaymentBadge {
  label: 'COD' | 'PAID' | 'UNPAID';
  className: string;
}

export function getPaymentBadge(
  paymentMethod: string | null | undefined,
  paymentStatus: string | null | undefined,
): PaymentBadge {
  if (paymentMethod === 'cod') {
    return { label: 'COD', className: 'bg-amber-50 text-amber-700 border-amber-200' };
  }
  if (paymentStatus === 'paid') {
    return { label: 'PAID', className: 'bg-emerald-50 text-emerald-700 border-emerald-200' };
  }
  return { label: 'UNPAID', className: 'bg-red-50 text-red-600 border-red-200' };
}
