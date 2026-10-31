// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { toPaise, fromPaise, round2 } from '@/lib/billMath';
import { verifyProviderCapture, type ProviderPayment } from '@/lib/paymentVerify';

describe('VC-3.5: single integer-paise source of truth', () => {
  it('rounds half-up on the decimal value instead of truncating the binary product', () => {
    // The drift: the displayed/DB rupee value (round2 → NUMERIC(10,2)) rounds a
    // half-paise up, while the raw `Math.round(rupees * 100)` truncates it
    // because 1.005 * 100 is 100.49999999999999 in binary.
    expect(round2(1.005)).toBe(1.01);
    expect(Math.round(1.005 * 100)).toBe(100);
    expect(toPaise(1.005)).toBe(101);
    expect(toPaise(100.005)).toBe(10001);
  });

  it('never splits the displayed rupees from the billed paise', () => {
    for (const v of [100.005, 99.995, 1.005, 0.005, 2.155, 250.5, 0.1 + 0.2]) {
      expect(fromPaise(toPaise(v))).toBe(round2(v));
    }
  });

  it('bills a ₹100.005 vector so DB total, RP amount and expected paise are identical', async () => {
    const dbTotalRupees = fromPaise(toPaise(100.005));
    expect(dbTotalRupees).toBe(100.01);

    const rpOrderAmountPaise = toPaise(dbTotalRupees);
    const expectedPaise = toPaise(dbTotalRupees);
    expect(rpOrderAmountPaise).toBe(10001);
    expect(expectedPaise).toBe(rpOrderAmountPaise);

    const provider: ProviderPayment = { id: 'pay_1', status: 'captured', amount: 10001 };
    const client = { payments: { fetch: async () => provider } };
    const capture = await verifyProviderCapture(client, 'pay_1', expectedPaise);
    expect(capture.ok).toBe(true);
    if (capture.ok) expect(capture.capturedPaise).toBe(10001);
  });

  it('does not flag a legitimate capture for a half-paise total', async () => {
    // Provider charged the canonical 101 paise (matching round2/DB); the old
    // raw-product path expected 100 and would have parked the order.
    const provider: ProviderPayment = { id: 'pay_1', status: 'captured', amount: 101 };
    const client = { payments: { fetch: async () => provider } };
    const capture = await verifyProviderCapture(client, 'pay_1', toPaise(1.005));
    expect(capture.ok).toBe(true);
    if (capture.ok) expect(capture.capturedPaise).toBe(101);
  });

  it('still flags a provider that captured the truncated legacy amount', async () => {
    const provider: ProviderPayment = { id: 'pay_1', status: 'captured', amount: 100 };
    const client = { payments: { fetch: async () => provider } };
    const capture = await verifyProviderCapture(client, 'pay_1', toPaise(1.005));
    expect(capture.ok).toBe(false);
    if (!capture.ok) expect(capture.error).toContain('mismatch');
  });
});
