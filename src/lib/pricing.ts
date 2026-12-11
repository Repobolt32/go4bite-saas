import {
  calculateDeliveryFee,
  DEFAULT_DELIVERY_RATE_PER_KM,
  MIN_DELIVERY_FEE_RUPEES,
} from '@/lib/deliveryFee';

/**
 * S2-02: one per-started-kilometre rate replaces the old slab ladder. Kept as
 * a small re-export module for callers/tests that imported pricing constants.
 */
export const DEFAULT_DELIVERY_RATE = DEFAULT_DELIVERY_RATE_PER_KM;
export const DELIVERY_FEE_FLOOR = MIN_DELIVERY_FEE_RUPEES;

export { calculateDeliveryFee };
