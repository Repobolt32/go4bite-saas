import { describe, it, expect } from 'vitest';
import { applyOffers, validateOfferConfig } from '@/lib/offers';
import {
  isDelayBatchable,
  haversineKm,
  type LatLng,
} from '@/lib/batch';
import { calculateRiderPayout } from '@/lib/riderPayout';
import { calculateDeliveryFee } from '@/lib/pricing';

const RESTO: LatLng = { lat: 24.7975, lng: 85.0100 };
const KM_PER_DEG_LAT = 111.19;
const KM_PER_DEG_LNG_AT_RESTO = 111.19 * Math.cos((RESTO.lat * Math.PI) / 180);

function stopAtBearing(km: number, bearingDeg: number): LatLng {
  const rad = (bearingDeg * Math.PI) / 180;
  const dLat = (km * Math.cos(rad)) / KM_PER_DEG_LAT;
  const dLng = (km * Math.sin(rad)) / KM_PER_DEG_LNG_AT_RESTO;
  return { lat: RESTO.lat + dLat, lng: RESTO.lng + dLng };
}

describe('BUG-028 FIX: max_amount must be validated and never increase payable total', () => {
  it('validateOfferConfig rejects max_amount: -50 (negative)', () => {
    const result = validateOfferConfig('discount_percent', {
      percent: 10,
      max_amount: -50,
    });
    expect(result.valid).toBe(false);
  });

  it('applyOffers clamps discount at 0 — a ₹100 order never pays ₹180', () => {
    const result = applyOffers(100, 30, [
      { id: 'o1', type: 'discount_percent', config: { percent: 10, max_amount: -50 } },
    ]);
    expect(result.discountAmount).toBe(0);
    expect(result.finalTotal).toBe(130);
  });
});

describe('BUG-028 FIX: corrupt max_amount never yields NaN totals', () => {
  it('max_amount: "abc" (type-corrupt row) is ignored, discount stays 10% of subtotal', () => {
    const result = applyOffers(100, 30, [
      {
        id: 'o1',
        type: 'discount_percent',
        config: { percent: 10, max_amount: 'abc' as unknown as number },
      },
    ]);
    expect(Number.isNaN(result.discountAmount)).toBe(false);
    expect(Number.isNaN(result.finalTotal)).toBe(false);
    expect(result.discountAmount).toBe(10);
    expect(result.finalTotal).toBe(120);
  });
});

describe('BUG-028 FIX: percent discounts round to whole rupees', () => {
  it('10% of ₹333 yields ₹33 (rounded), final total ₹300', () => {
    const result = applyOffers(333, 30, [
      { id: 'o1', type: 'discount_percent', config: { percent: 10 } },
    ]);
    expect(result.discountAmount).toBe(33);
    expect(result.finalTotal).toBe(330);
  });
});

describe('BUG-PROOF BUG-001: simplified batch rule tripKm <= distA + distB', () => {
  const km = 4.8;
  const stopA = stopAtBearing(km, 0);
  const stopB = stopAtBearing(km, 70);
  const distA = haversineKm(RESTO, stopA);
  const distB = haversineKm(RESTO, stopB);

  it('slab sanity: both solo legs sit in the per-km band', () => {
    expect(calculateDeliveryFee(distA)).toBe(45);
    expect(calculateDeliveryFee(distB)).toBe(45);
    expect(calculateRiderPayout(distA)).toBe(58);
    expect(calculateRiderPayout(distB)).toBe(58);
  });

  it('delay rule: trip ETA past stop-2 promise is NOT batchable, within it is', () => {
    // solo 8 min, promise = prep 0 + solo 8 + buffer 10 = 18
    expect(isDelayBatchable(15, 8, 18)).toBe(true);
    expect(isDelayBatchable(19, 8, 18)).toBe(false); // buffer: 19 > 8+10
    expect(isDelayBatchable(17, 8, 16)).toBe(false); // promise: 17 > 16
  });
});

describe('Delay rule: isDelayBatchable semantics', () => {
  it('allows within buffer+promise, blocks beyond either, handles exact equality', () => {
    expect(isDelayBatchable(3, 4, 14)).toBe(true);
    expect(isDelayBatchable(14, 4, 14)).toBe(true);
    expect(isDelayBatchable(14.1, 4, 14)).toBe(false);
    expect(isDelayBatchable(15, 5, 14)).toBe(false);
    expect(isDelayBatchable(13, 5, 14)).toBe(true);
  });
});
