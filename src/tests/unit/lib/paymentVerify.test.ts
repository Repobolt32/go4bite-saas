import { describe, it, expect, vi } from 'vitest';
import { verifyProviderCapture, classifyPaymentDivergence } from '@/lib/paymentVerify';

function clientWith(payment: unknown, throws = false) {
  return {
    payments: {
      fetch: throws ? vi.fn().mockRejectedValue(new Error('down')) : vi.fn().mockResolvedValue(payment),
    },
  };
}

describe('verifyProviderCapture (HUNT-012)', () => {
  it('accepts a captured payment for the exact expected paise', async () => {
    const res = await verifyProviderCapture(
      clientWith({ id: 'pay_1', status: 'captured', amount: 45000, amount_refunded: 0 }),
      'pay_1',
      45000,
    );
    expect(res).toEqual({ ok: true, capturedPaise: 45000 });
  });

  it('rejects a non-captured provider status', async () => {
    const res = await verifyProviderCapture(
      clientWith({ id: 'pay_1', status: 'authorized', amount: 45000 }),
      'pay_1',
      45000,
    );
    expect(res.ok).toBe(false);
  });

  it('rejects an amount mismatch', async () => {
    const res = await verifyProviderCapture(
      clientWith({ id: 'pay_1', status: 'captured', amount: 40000 }),
      'pay_1',
      45000,
    );
    expect(res.ok).toBe(false);
    expect((res as { error: string }).error).toContain('mismatch');
  });

  it('fails closed when the provider is unreachable', async () => {
    const res = await verifyProviderCapture(clientWith(null, true), 'pay_1', 45000);
    expect(res.ok).toBe(false);
  });

  it('subtracts refunded amounts before comparing', async () => {
    const res = await verifyProviderCapture(
      clientWith({ id: 'pay_1', status: 'captured', amount: 45000, amount_refunded: 45000 }),
      'pay_1',
      45000,
    );
    expect(res.ok).toBe(false);
  });
});

describe('classifyPaymentDivergence (HUNT-013)', () => {
  const order = { id: 'o1', payment_status: 'pending', total_amount: 450, razorpay_order_id: 'rzp_1' };

  it('flags captured-but-not-paid', () => {
    expect(
      classifyPaymentDivergence(order, { id: 'p', status: 'captured', amount: 45000 }, 45000),
    ).toBe('captured-but-not-paid');
  });

  it('flags paid-but-not-captured', () => {
    expect(
      classifyPaymentDivergence(
        { ...order, payment_status: 'paid' },
        { id: 'p', status: 'failed', amount: 45000 },
        45000,
      ),
    ).toBe('paid-but-not-captured');
  });

  it('flags amount mismatch', () => {
    expect(
      classifyPaymentDivergence(order, { id: 'p', status: 'captured', amount: 40000 }, 45000),
    ).toBe('amount-mismatch');
  });

  it('flags an untraceable provider order either side missing', () => {
    expect(classifyPaymentDivergence(null, { id: 'p', status: 'captured', amount: 1 }, 1)).toBe(
      'untraceable-provider-order',
    );
    expect(classifyPaymentDivergence(order, null, 45000)).toBe('untraceable-provider-order');
  });

  it('P5: a partial provider refund is not an amount mismatch', () => {
    expect(
      classifyPaymentDivergence(
        { ...order, payment_status: 'paid' },
        { id: 'p', status: 'captured', amount: 45000, amount_refunded: 5000 },
        45000,
      ),
    ).toBe('already-refunded');
  });

  it('P5: a fully refunded provider payment is left alone', () => {
    expect(
      classifyPaymentDivergence(
        { ...order, payment_status: 'refunded' },
        { id: 'p', status: 'captured', amount: 45000, amount_refunded: 45000 },
        45000,
      ),
    ).toBe('already-refunded');
  });

  it('passes a consistent paid order', () => {
    expect(
      classifyPaymentDivergence(
        { ...order, payment_status: 'paid' },
        { id: 'p', status: 'captured', amount: 45000 },
        45000,
      ),
    ).toBe('consistent');
  });
});
