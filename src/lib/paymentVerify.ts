// HUNT-012–015: provider-truth helpers for Razorpay reconciliation.
// A valid signature (or a captured webhook event) proves the payload came from
// Razorpay — it does NOT prove money was captured for the right amount. Every
// confirmation path must fetch the provider payment and compare status + amount.

export interface ProviderPayment {
  id: string;
  status: string;
  amount: number | string;
  amount_refunded?: number | string;
  order_id?: string;
}

export interface PaymentFetchClient {
  payments: {
    fetch: (paymentId: string) => Promise<ProviderPayment>;
  };
}

export type CaptureCheck =
  | { ok: true; capturedPaise: number }
  | { ok: false; error: string };

/** Fetch the provider payment and prove it is captured for exactly the expected paise. */
export async function verifyProviderCapture(
  client: PaymentFetchClient,
  paymentId: string,
  expectedTotalPaise: number,
): Promise<CaptureCheck> {
  if (!paymentId) return { ok: false, error: 'Missing provider payment id' };
  if (!Number.isFinite(expectedTotalPaise) || expectedTotalPaise <= 0) {
    return { ok: false, error: 'Invalid expected amount' };
  }
  let payment: ProviderPayment;
  try {
    payment = await client.payments.fetch(paymentId);
  } catch {
    // Provider unreachable: fail closed — never mark paid on a guess.
    return { ok: false, error: 'Provider unreachable — cannot confirm capture' };
  }
  if (!payment || payment.status !== 'captured') {
    return { ok: false, error: `Provider status is ${payment?.status ?? 'unknown'} (not captured)` };
  }
  const capturedPaise = Number(payment.amount) - Number(payment.amount_refunded ?? 0);
  if (!Number.isFinite(capturedPaise) || capturedPaise !== expectedTotalPaise) {
    return {
      ok: false,
      error: `Provider amount mismatch: captured ${capturedPaise} paise, expected ${expectedTotalPaise}`,
    };
  }
  return { ok: true, capturedPaise };
}

export interface DbOrderLite {
  id: string;
  payment_status: string;
  total_amount: number;
  razorpay_order_id?: string | null;
  razorpay_payment_id?: string | null;
}

export type Divergence =
  | 'consistent'
  | 'captured-but-not-paid'
  | 'paid-but-not-captured'
  | 'amount-mismatch'
  | 'already-refunded'
  | 'untraceable-provider-order';

/**
 * Classify one DB order against its provider payment (HUNT-013 orphan sweep).
 * Either side may be missing: a null order means the provider holds money for
 * an order the DB never linked; a null payment means the DB references a
 * provider record that does not exist.
 */
export function classifyPaymentDivergence(
  order: DbOrderLite | null,
  provider: ProviderPayment | null,
  expectedTotalPaise: number,
): Divergence {
  if (!order || !provider) return 'untraceable-provider-order';
  const originalPaise = Number(provider.amount);
  if (originalPaise !== expectedTotalPaise) return 'amount-mismatch';

  // P5: amount_refunded is money intentionally returned, not a capture
  // mismatch. Never let a partial/full refund look like a wrong charge and
  // queue a second (full) auto-refund.
  const refundedPaise = Number(provider.amount_refunded ?? 0);
  if (refundedPaise > 0) return 'already-refunded';

  const capturedPaise = originalPaise;
  const providerCaptured = provider.status === 'captured' && capturedPaise > 0;
  const dbPaid = order.payment_status === 'paid';
  if (providerCaptured && !dbPaid) return 'captured-but-not-paid';
  if (dbPaid && !providerCaptured) return 'paid-but-not-captured';
  return 'consistent';
}
