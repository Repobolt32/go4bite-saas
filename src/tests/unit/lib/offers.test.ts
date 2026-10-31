import { describe, it, expect } from 'vitest';
import { applyOffers, validateOfferConfig, type ActiveOffer } from '@/lib/offers';

describe('applyOffers', () => {
  describe('no offers', () => {
    it('should return unchanged totals when no offers provided', () => {
      const result = applyOffers(350, 30, []);

      expect(result.discountAmount).toBe(0);
      expect(result.finalDeliveryFee).toBe(30);
      expect(result.finalTotal).toBe(380);
      expect(result.appliedOffers).toEqual([]);
    });

    it('should return unchanged totals when offers array is empty', () => {
      const result = applyOffers(100, 45, []);

      expect(result.discountAmount).toBe(0);
      expect(result.finalDeliveryFee).toBe(45);
      expect(result.finalTotal).toBe(145);
    });
  });

  describe('discount_percent offers', () => {
    it('should apply 10% discount to subtotal', () => {
      const offers: ActiveOffer[] = [
        { id: '1', type: 'discount_percent', config: { percent: 10 } },
      ];

      const result = applyOffers(350, 30, offers);

      expect(result.discountAmount).toBe(35);
      expect(result.finalDeliveryFee).toBe(30);
      expect(result.finalTotal).toBe(345);
    });

    it('should cap discount at max_amount', () => {
      const offers: ActiveOffer[] = [
        { id: '1', type: 'discount_percent', config: { percent: 50, max_amount: 100 } },
      ];

      const result = applyOffers(500, 30, offers);

      expect(result.discountAmount).toBe(100);
      expect(result.finalTotal).toBe(430);
    });

    it('should apply full percentage when below max_amount cap', () => {
      const offers: ActiveOffer[] = [
        { id: '1', type: 'discount_percent', config: { percent: 50, max_amount: 100 } },
      ];

      const result = applyOffers(100, 30, offers);

      expect(result.discountAmount).toBe(50);
      expect(result.finalTotal).toBe(80);
    });

    it('should clamp discount to subtotal (never negative)', () => {
      const offers: ActiveOffer[] = [
        { id: '1', type: 'discount_percent', config: { percent: 100 } },
      ];

      const result = applyOffers(50, 30, offers);

      expect(result.discountAmount).toBe(50);
      expect(result.finalTotal).toBe(30);
    });

    it('should handle 0 subtotal gracefully', () => {
      const offers: ActiveOffer[] = [
        { id: '1', type: 'discount_percent', config: { percent: 10 } },
      ];

      const result = applyOffers(0, 30, offers);

      expect(result.discountAmount).toBe(0);
      expect(result.finalTotal).toBe(30);
    });
  });

  describe('free_delivery offers', () => {
    it('should waive delivery fee when subtotal meets threshold', () => {
      const offers: ActiveOffer[] = [
        { id: '1', type: 'free_delivery', config: { threshold: 200 } },
      ];

      const result = applyOffers(250, 30, offers);

      expect(result.discountAmount).toBe(0);
      expect(result.finalDeliveryFee).toBe(0);
      expect(result.finalTotal).toBe(250);
    });

    it('should waive delivery fee when subtotal equals threshold exactly', () => {
      const offers: ActiveOffer[] = [
        { id: '1', type: 'free_delivery', config: { threshold: 200 } },
      ];

      const result = applyOffers(200, 30, offers);

      expect(result.finalDeliveryFee).toBe(0);
      expect(result.finalTotal).toBe(200);
    });

    it('should NOT waive delivery fee when subtotal is below threshold', () => {
      const offers: ActiveOffer[] = [
        { id: '1', type: 'free_delivery', config: { threshold: 200 } },
      ];

      const result = applyOffers(199, 30, offers);

      expect(result.finalDeliveryFee).toBe(30);
      expect(result.finalTotal).toBe(229);
    });

    it('should handle threshold of 0 (always free delivery)', () => {
      const offers: ActiveOffer[] = [
        { id: '1', type: 'free_delivery', config: { threshold: 0 } },
      ];

      const result = applyOffers(10, 30, offers);

      expect(result.finalDeliveryFee).toBe(0);
      expect(result.finalTotal).toBe(10);
    });
  });

  describe('combined offers', () => {
    it('should apply both discount and free delivery together', () => {
      const offers: ActiveOffer[] = [
        { id: '1', type: 'discount_percent', config: { percent: 10 } },
        { id: '2', type: 'free_delivery', config: { threshold: 200 } },
      ];

      const result = applyOffers(350, 30, offers);

      expect(result.discountAmount).toBe(35);
      expect(result.finalDeliveryFee).toBe(0);
      expect(result.finalTotal).toBe(315);
    });

    it('should apply discount but not free delivery when below threshold', () => {
      const offers: ActiveOffer[] = [
        { id: '1', type: 'discount_percent', config: { percent: 10 } },
        { id: '2', type: 'free_delivery', config: { threshold: 200 } },
      ];

      const result = applyOffers(150, 30, offers);

      expect(result.discountAmount).toBe(15);
      expect(result.finalDeliveryFee).toBe(30);
      expect(result.finalTotal).toBe(165);
    });

    it('should use only first discount offer when multiple exist', () => {
      const offers: ActiveOffer[] = [
        { id: '1', type: 'discount_percent', config: { percent: 10 } },
        { id: '2', type: 'discount_percent', config: { percent: 20 } },
      ];

      const result = applyOffers(100, 30, offers);

      expect(result.discountAmount).toBe(10);
    });

    it('should use only first free_delivery offer when multiple exist', () => {
      const offers: ActiveOffer[] = [
        { id: '1', type: 'free_delivery', config: { threshold: 300 } },
        { id: '2', type: 'free_delivery', config: { threshold: 100 } },
      ];

      const result = applyOffers(200, 30, offers);

      expect(result.finalDeliveryFee).toBe(30);
    });
  });

  describe('appliedOffers tracking', () => {
    it('should track which offers were applied', () => {
      const offers: ActiveOffer[] = [
        { id: 'disc-1', type: 'discount_percent', config: { percent: 10 } },
        { id: 'free-1', type: 'free_delivery', config: { threshold: 200 } },
      ];

      const result = applyOffers(250, 30, offers);

      expect(result.appliedOffers).toHaveLength(2);
      expect(result.appliedOffers[0].id).toBe('disc-1');
      expect(result.appliedOffers[1].id).toBe('free-1');
    });

    it('should not include free_delivery in appliedOffers when threshold not met', () => {
      const offers: ActiveOffer[] = [
        { id: 'disc-1', type: 'discount_percent', config: { percent: 10 } },
        { id: 'free-1', type: 'free_delivery', config: { threshold: 500 } },
      ];

      const result = applyOffers(100, 30, offers);

      expect(result.appliedOffers).toHaveLength(1);
      expect(result.appliedOffers[0].id).toBe('disc-1');
    });
  });

  describe('edge cases', () => {
    it('should handle very large percentages gracefully', () => {
      const offers: ActiveOffer[] = [
        { id: '1', type: 'discount_percent', config: { percent: 200 } },
      ];

      const result = applyOffers(100, 30, offers);

      expect(result.discountAmount).toBe(100);
      expect(result.finalTotal).toBe(30);
    });

    it('should handle decimal percentages correctly', () => {
      const offers: ActiveOffer[] = [
        { id: '1', type: 'discount_percent', config: { percent: 7.5 } },
      ];

      const result = applyOffers(200, 30, offers);

      expect(result.discountAmount).toBe(15);
    });

    it('should handle zero delivery fee gracefully', () => {
      const offers: ActiveOffer[] = [
        { id: '1', type: 'discount_percent', config: { percent: 10 } },
      ];

      const result = applyOffers(100, 0, offers);

      expect(result.discountAmount).toBe(10);
      expect(result.finalDeliveryFee).toBe(0);
      expect(result.finalTotal).toBe(90);
    });
  });
});

describe('validateOfferConfig', () => {
  describe('discount_percent', () => {
    it('should accept valid config with percent', () => {
      const result = validateOfferConfig('discount_percent', { percent: 10 });
      expect(result.valid).toBe(true);
    });

    it('should accept config with percent and max_amount', () => {
      const result = validateOfferConfig('discount_percent', { percent: 10, max_amount: 100 });
      expect(result.valid).toBe(true);
    });

    it('should reject config without percent', () => {
      const result = validateOfferConfig('discount_percent', { max_amount: 100 });
      expect(result.valid).toBe(false);
      expect(result.error).toContain('percent');
    });

    it('should reject config with percent <= 0', () => {
      const result = validateOfferConfig('discount_percent', { percent: 0 });
      expect(result.valid).toBe(false);
    });

    it('should reject config with percent > 100', () => {
      const result = validateOfferConfig('discount_percent', { percent: 101 });
      expect(result.valid).toBe(false);
    });
  });

  describe('free_delivery', () => {
    it('should accept valid config with threshold', () => {
      const result = validateOfferConfig('free_delivery', { threshold: 200 });
      expect(result.valid).toBe(true);
    });

    it('should accept threshold of 0', () => {
      const result = validateOfferConfig('free_delivery', { threshold: 0 });
      expect(result.valid).toBe(true);
    });

    it('should reject config without threshold', () => {
      const result = validateOfferConfig('free_delivery', {});
      expect(result.valid).toBe(false);
      expect(result.error).toContain('threshold');
    });

    it('should reject config with negative threshold', () => {
      const result = validateOfferConfig('free_delivery', { threshold: -10 });
      expect(result.valid).toBe(false);
    });
  });
});

describe('BUG-028 property: finalTotal is bounded for ANY config input', () => {
  const percentInputs: unknown[] = [0, -10, 1, 7.5, 50, 100, 150, 'abc', null, undefined, NaN, Infinity];
  const maxAmountInputs: unknown[] = [-100, -0.5, 0, 0.5, 50, 100, 10000, 'abc', '', null, undefined, NaN, Infinity];

  function makeOffers(config: Record<string, unknown>): ActiveOffer[] {
    return [{ id: 'p1', type: 'discount_percent', config }];
  }

  it.each(percentInputs.flatMap(p =>
    maxAmountInputs.map(m => ({ p, m }))
  ))('discount bounded by [0, subtotal] and finalTotal finite >= deliveryFee for percent=%p, max_amount=%p', ({ p, m }) => {
    const config: Record<string, unknown> = { percent: p, max_amount: m };
    for (const subtotal of [0, 1, 99.99, 333, 500, 100000]) {
      const deliveryFee = 30;
      const result = applyOffers(subtotal, deliveryFee, makeOffers(config));

      expect(Number.isFinite(result.discountAmount)).toBe(true);
      expect(Number.isFinite(result.finalTotal)).toBe(true);
      expect(result.discountAmount).toBeGreaterThanOrEqual(0);
      expect(result.discountAmount).toBeLessThanOrEqual(subtotal);
      expect(result.finalTotal).toBeGreaterThanOrEqual(deliveryFee);
      expect(result.finalTotal).toBeLessThanOrEqual(subtotal + deliveryFee);
      expect(Number.isInteger(result.discountAmount)).toBe(true);
    }
  });

  it('free_delivery configs also never produce unbounded totals', () => {
    const thresholdInputs: unknown[] = [-5, 0, 100, 1e9, 'abc', null, undefined, NaN];
    for (const threshold of thresholdInputs) {
      const result = applyOffers(333, 30, [
        { id: 'p2', type: 'free_delivery', config: { threshold } as ActiveOffer['config'] },
      ]);
      expect(Number.isFinite(result.finalTotal)).toBe(true);
      expect(result.finalTotal).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('HUNT-M06, M07, M08: Edge cases in applyOffers', () => {
  it('HUNT-M06: applyOffers with negative subtotal produces discount >= 0', () => {
    const offers: ActiveOffer[] = [
      { id: '1', type: 'discount_percent', config: { percent: 10 } },
    ];
    const result = applyOffers(-100, 30, offers);
    expect(result.discountAmount).toBe(0);
    expect(result.discountAmount).toBeGreaterThanOrEqual(0);
  });

  it('HUNT-M07: discount offer not pushed to appliedOffers when discountAmount is 0', () => {
    const offers: ActiveOffer[] = [
      { id: '1', type: 'discount_percent', config: { percent: 10 } },
    ];
    const result = applyOffers(0, 30, offers);
    expect(result.discountAmount).toBe(0);
    expect(result.appliedOffers).toHaveLength(0);
  });

  it('HUNT-M08: poisoned config (percent string or invalid max_amount) is rejected/not applied', () => {
    const poisonedOffers: ActiveOffer[] = [
      { id: '1', type: 'discount_percent', config: { percent: '50' as unknown as number, max_amount: 'abc' as unknown as number } },
    ];
    const result = applyOffers(100, 30, poisonedOffers);
    expect(result.discountAmount).toBe(0);
    expect(result.appliedOffers).toHaveLength(0);
  });
});
