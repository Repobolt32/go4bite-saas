import { logger } from '@/lib/logger';

/**
 * Provider-side refund reconciliation.
 *
 * `payments.fetch(paymentId).amount_refunded` only counts refunds the provider
 * has already settled. A refund submitted with `speed: 'normal'` starts life
 * as `pending` and is invisible there until it settles. Retrying a refund
 * based on `amount_refunded` alone can therefore submit the same money twice
 * while the first request is still in flight (issue #41).
 *
 * `listProviderRefunds` reads the payment's refund list so callers can treat
 * in-flight refunds as already committed and only retry the remainder.
 */

export interface ProviderRefundState {
  /** True when the provider's refund list was read successfully. */
  known: boolean;
  /** Refunds created by the provider but not settled yet, in paise. */
  pendingPaise: number;
  /** Refunds the provider reports as processed, in paise. */
  settledPaise: number;
}

interface ProviderRefundEntry {
  status?: string;
  amount?: number | string;
}

interface ProviderRefundListClient {
  payments?: {
    fetchMultipleRefund?: (paymentId: string) => Promise<{ items?: ProviderRefundEntry[] } | null>;
  } | null;
}

const UNKNOWN_PROVIDER_REFUNDS: ProviderRefundState = {
  known: false,
  pendingPaise: 0,
  settledPaise: 0,
};

export async function listProviderRefunds(
  client: ProviderRefundListClient | null | undefined,
  paymentId: string,
): Promise<ProviderRefundState> {
  const payments = client?.payments;
  const fetchMultipleRefund = payments?.fetchMultipleRefund;
  if (!payments || typeof fetchMultipleRefund !== 'function') {
    // A client without refund listing cannot be reconciled. Callers must treat
    // this as unknown and must not assume no refund is in flight.
    return UNKNOWN_PROVIDER_REFUNDS;
  }

  try {
    const result = await fetchMultipleRefund.call(payments, paymentId);
    const items = Array.isArray(result?.items) ? result.items : [];
    let pendingPaise = 0;
    let settledPaise = 0;
    for (const refund of items) {
      const amount = Math.round(Number(refund.amount));
      if (!Number.isFinite(amount) || amount <= 0) continue;
      if (refund.status === 'pending') pendingPaise += amount;
      else if (refund.status === 'processed') settledPaise += amount;
    }
    return { known: true, pendingPaise, settledPaise };
  } catch (err) {
    logger.error('[refundReconciliation] Failed to list provider refunds:', err);
    return UNKNOWN_PROVIDER_REFUNDS;
  }
}

/**
 * Provider-settled total: the larger of `amount_refunded` and the sum of the
 * refund list's `processed` entries. The two can lag each other briefly.
 */
export function settledRefundPaise(
  amountRefundedPaise: number,
  state: ProviderRefundState,
): number {
  const raw = Number(amountRefundedPaise);
  const fromPayment = Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0;
  return Math.max(fromPayment, state.settledPaise);
}

/**
 * Total committed against the payment: settled money plus refunds currently in
 * flight. A retry must subtract this, never `amount_refunded` alone.
 */
export function committedRefundPaise(
  amountRefundedPaise: number,
  state: ProviderRefundState,
): number {
  return settledRefundPaise(amountRefundedPaise, state) + state.pendingPaise;
}
