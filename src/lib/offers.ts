export interface ActiveOffer {
  id: string;
  type: 'discount_percent' | 'free_delivery';
  config: {
    percent?: number;
    max_amount?: number;
    threshold?: number;
  };
}

export interface OfferResult {
  discountAmount: number;
  finalDeliveryFee: number;
  finalTotal: number;
  appliedOffers: ActiveOffer[];
}

export function applyOffers(
  subtotal: number,
  deliveryFee: number,
  offers: ActiveOffer[]
): OfferResult {
  const appliedOffers: ActiveOffer[] = [];
  const safeSubtotal = Number.isFinite(subtotal) && subtotal > 0 ? subtotal : 0;

  let discountAmount = 0;
  const discountOffer = offers.find(o => o.type === 'discount_percent');
  if (discountOffer) {
    const percentInput = discountOffer.config.percent;
    const maxAmountInput = discountOffer.config.max_amount;

    const isPoisonedPercent =
      percentInput !== undefined &&
      (typeof percentInput !== 'number' || !Number.isFinite(percentInput));

    if (
      !isPoisonedPercent &&
      typeof percentInput === 'number' &&
      Number.isFinite(percentInput) &&
      percentInput > 0 &&
      safeSubtotal > 0
    ) {
      let rawDiscount = Math.min(safeSubtotal * (percentInput / 100), safeSubtotal);
      if (typeof maxAmountInput === 'number' && Number.isFinite(maxAmountInput)) {
        rawDiscount = Math.min(rawDiscount, maxAmountInput);
      }
      discountAmount = Math.max(0, Math.min(Math.round(rawDiscount), Math.floor(safeSubtotal)));
      if (discountAmount > 0) {
        appliedOffers.push(discountOffer);
      }
    }
  }

  let finalDeliveryFee = Number.isFinite(deliveryFee) && deliveryFee > 0 ? deliveryFee : 0;
  const freeDeliveryOffer = offers.find(o => o.type === 'free_delivery');
  if (freeDeliveryOffer) {
    const thresholdInput = freeDeliveryOffer.config.threshold;
    const isPoisonedThreshold =
      thresholdInput !== undefined &&
      (typeof thresholdInput !== 'number' || !Number.isFinite(thresholdInput));

    if (!isPoisonedThreshold) {
      const threshold = typeof thresholdInput === 'number' && thresholdInput >= 0 ? thresholdInput : 0;
      if (safeSubtotal >= threshold) {
        finalDeliveryFee = 0;
        appliedOffers.push(freeDeliveryOffer);
      }
    }
  }

  const finalTotal = Math.max(0, safeSubtotal - discountAmount) + finalDeliveryFee;

  return {
    discountAmount,
    finalDeliveryFee,
    finalTotal,
    appliedOffers,
  };
}

export function validateOfferConfig(
  type: ActiveOffer['type'],
  config: Record<string, unknown>
): { valid: boolean; error?: string } {
  if (type === 'discount_percent') {
    if (typeof config.percent !== 'number' || config.percent <= 0 || config.percent >= 100) {
      return { valid: false, error: 'discount_percent requires percent between 1 and 99' };
    }
    if (
      config.max_amount !== undefined &&
      (typeof config.max_amount !== 'number' ||
        !Number.isFinite(config.max_amount) ||
        config.max_amount <= 0)
    ) {
      return { valid: false, error: 'discount_percent requires max_amount to be a positive number' };
    }
    return { valid: true };
  }

  if (type === 'free_delivery') {
    if (typeof config.threshold !== 'number' || config.threshold < 0) {
      return { valid: false, error: 'free_delivery requires threshold >= 0' };
    }
    return { valid: true };
  }

  return { valid: false, error: `Unknown offer type: ${type}` };
}
