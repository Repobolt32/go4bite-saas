import { calculateDeliveryFee, DEFAULT_DELIVERY_FEE_CONFIG } from '@/lib/deliveryFee';

export const DELIVERY_FEE_SLABS = {
  UPTO_2KM: DEFAULT_DELIVERY_FEE_CONFIG.upTo2Km,
  UPTO_3KM: DEFAULT_DELIVERY_FEE_CONFIG.upTo3Km,
  UPTO_5KM: DEFAULT_DELIVERY_FEE_CONFIG.upTo5Km,
} as const;
export const AFTER_5KM_BASE = DEFAULT_DELIVERY_FEE_CONFIG.after5Base;
export const AFTER_5KM_PER_KM = DEFAULT_DELIVERY_FEE_CONFIG.after5PerKm;

export { calculateDeliveryFee };
