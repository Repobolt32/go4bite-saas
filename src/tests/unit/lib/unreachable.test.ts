import { describe, it, expect } from 'vitest';
import {
  UNREACHABLE_WAIT_MINUTES,
  canDeliverSecondStop,
  canUseLeaveAtDoor,
  computeUnreachableDeadline,
  computeUnreachableMoney,
  isCallOnlyReport,
  isDeadlineDue,
  isReportedOpenReport,
  normalizeReportKind,
  resolveReturnClockStart,
  shouldSetPrepaidOnly,
  validatePinProof,
} from '@/lib/unreachable';
import { haversineKm } from '@/lib/batch';

describe('S3 unreachable protocol rules', () => {
  it('starts the fixed seven-minute wait at the first call tap', () => {
    const first = new Date('2026-12-12T10:00:00.000Z');
    expect(computeUnreachableDeadline(first)?.toISOString()).toBe(
      '2026-12-12T10:07:00.000Z',
    );
    expect(UNREACHABLE_WAIT_MINUTES).toBe(7);
    expect(computeUnreachableDeadline('not-a-date')).toBeNull();
  });

  it('treats a deadline as due only at or after its instant', () => {
    const deadline = '2026-12-12T10:07:00.000Z';
    expect(isDeadlineDue(deadline, new Date('2026-12-12T10:06:59.000Z'))).toBe(false);
    expect(isDeadlineDue(deadline, new Date('2026-12-12T10:07:00.000Z'))).toBe(true);
    expect(isDeadlineDue(null)).toBe(false);
  });

  it('distinguishes a call-only row from a formally reported open report', () => {
    expect(isCallOnlyReport({ status: 'open', reported_at: null })).toBe(true);
    expect(isReportedOpenReport({ status: 'open', reported_at: null })).toBe(false);
    expect(
      isReportedOpenReport({ status: 'open', reported_at: '2026-12-12T10:00:00Z' }),
    ).toBe(true);
    expect(isReportedOpenReport({ status: 'reached', reported_at: '2026-12-12T10:00:00Z' })).toBe(
      false,
    );
  });

  it('normalizes report kinds', () => {
    expect(normalizeReportKind('refused')).toBe('refused');
    expect(normalizeReportKind('unreachable')).toBe('unreachable');
    expect(normalizeReportKind('anything')).toBe('unreachable');
  });

  it('allows stop 2 only when stop 1 is delivered or has an open report', () => {
    expect(canDeliverSecondStop('delivered', false)).toBe(true);
    expect(canDeliverSecondStop('out_for_delivery', true)).toBe(true);
    expect(canDeliverSecondStop('out_for_delivery', false)).toBe(false);
    expect(canDeliverSecondStop('cancelled', false)).toBe(false);
  });

  it('defers a batch stop-1 return clock until the survivor is delivered', () => {
    const now = new Date('2026-12-12T10:00:00.000Z');
    expect(
      resolveReturnClockStart({
        batchId: 'b1',
        batchIndex: 1,
        survivorStatus: 'out_for_delivery',
        now,
      }),
    ).toBeNull();
    expect(
      resolveReturnClockStart({
        batchId: 'b1',
        batchIndex: 1,
        survivorStatus: 'delivered',
        now,
      }),
    ).toBe(now.toISOString());
    expect(
      resolveReturnClockStart({
        batchId: null,
        batchIndex: null,
        survivorStatus: null,
        now,
      }),
    ).toBe(now.toISOString());
  });

  it('validates a fresh fix at the pin and rejects stale/far/missing fixes', () => {
    const now = new Date('2026-12-12T10:00:00.000Z');
    const base = {
      riderLat: 12.9,
      riderLng: 77.6,
      orderLat: 12.9,
      orderLng: 77.6,
      fixUpdatedAt: new Date('2026-12-12T09:59:30.000Z'),
      now,
      distanceKm: haversineKm,
    };
    expect(validatePinProof(base)).toMatchObject({ ok: true, lat: 12.9, lng: 77.6 });

    const stale = validatePinProof({
      ...base,
      fixUpdatedAt: new Date('2026-12-12T09:58:00.000Z'),
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.error).toMatch(/stale/i);

    const far = validatePinProof({ ...base, orderLat: 12.95, orderLng: 77.65 });
    expect(far.ok).toBe(false);
    if (!far.ok) expect(far.error).toMatch(/not at the delivery address/i);

    const missing = validatePinProof({ ...base, riderLat: null });
    expect(missing.ok).toBe(false);
  });

  it('limits leave-at-door to prepaid orders with a tenant setting or owner authorization', () => {
    expect(
      canUseLeaveAtDoor({
        tenantEnabled: true,
        ownerAuthorized: false,
        paymentMethod: 'online',
        orderStatus: 'out_for_delivery',
      }).allowed,
    ).toBe(true);
    expect(
      canUseLeaveAtDoor({
        tenantEnabled: false,
        ownerAuthorized: true,
        paymentMethod: 'online',
        orderStatus: 'out_for_delivery',
      }).allowed,
    ).toBe(true);
    expect(
      canUseLeaveAtDoor({
        tenantEnabled: true,
        ownerAuthorized: true,
        paymentMethod: 'cod',
        orderStatus: 'out_for_delivery',
      }).allowed,
    ).toBe(false);
    expect(
      canUseLeaveAtDoor({
        tenantEnabled: false,
        ownerAuthorized: false,
        paymentMethod: 'online',
        orderStatus: 'out_for_delivery',
      }).allowed,
    ).toBe(false);
    expect(
      canUseLeaveAtDoor({
        tenantEnabled: true,
        ownerAuthorized: false,
        paymentMethod: 'online',
        orderStatus: 'preparing',
      }).allowed,
    ).toBe(false);
  });

  it('flags a phone prepaid-only only for a COD unreachable/refusal', () => {
    expect(shouldSetPrepaidOnly({ paymentMethod: 'cod', reportKind: 'unreachable' })).toBe(true);
    expect(shouldSetPrepaidOnly({ paymentMethod: 'cod', reportKind: 'refused' })).toBe(true);
    expect(shouldSetPrepaidOnly({ paymentMethod: 'online', reportKind: 'unreachable' })).toBe(false);
  });

  it('pays the rider once and applies the stage-3 customer-caused math (prepaid)', () => {
    const money = computeUnreachableMoney({
      paymentMethod: 'online',
      policy: { type: 'percentage', value: 40 },
      items: [{ price: 500, quantity: 1 }],
      discountAmount: 0,
      deliveryFee: 50,
      totalAmount: 550,
      taxEnabled: false,
      taxMode: 'exclusive',
    });
    // Fee 40% of 500 = 200; refund = 550 - 200 - 50 = 300; rider pay 50.
    expect(money.cancellationFee).toBe(200);
    expect(money.keptDeliveryFee).toBe(50);
    expect(money.riderPay).toBe(50);
    expect(money.refundAmount).toBe(300);
  });

  it('zeroes the COD fee and refund but still pays the rider', () => {
    const money = computeUnreachableMoney({
      paymentMethod: 'cod',
      policy: { type: 'percentage', value: 40 },
      items: [{ price: 500, quantity: 1 }],
      deliveryFee: 50,
      totalAmount: 550,
      taxEnabled: true,
      taxMode: 'inclusive',
    });
    expect(money.cancellationFee).toBe(0);
    expect(money.refundAmount).toBe(0);
    expect(money.riderPay).toBe(50);
  });
});
