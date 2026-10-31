import { logger } from '@/lib/logger';

export interface DeliveryFeeConfig {
  upTo2Km: number;
  upTo3Km: number;
  upTo5Km: number;
  after5Base: number;
  after5PerKm: number;
}

const MAX_FEE_VALUE = 10000;

function envInt(name: string, fallback: number, min: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed) || parsed < min || parsed > MAX_FEE_VALUE) {
    logger.warn(`[deliveryFee] invalid ${name}="${raw}", falling back to default ${fallback}`);
    return fallback;
  }
  return parsed;
}

export const DEFAULT_DELIVERY_FEE_CONFIG: DeliveryFeeConfig = {
  upTo2Km: envInt('DELIVERY_FEE_UPTO_2KM', 30, 1),
  upTo3Km: envInt('DELIVERY_FEE_UPTO_3KM', 35, 1),
  upTo5Km: envInt('DELIVERY_FEE_UPTO_5KM', 45, 1),
  after5Base: envInt('AFTER_5KM_BASE', 15, 0),
  after5PerKm: envInt('AFTER_5KM_PER_KM', 7, 1),
};

function pick(rowValue: unknown, fallback: number): number {
  if (rowValue === null || rowValue === undefined || rowValue === '') return fallback;
  const n = Number(rowValue);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function calculateDeliveryFee(
  distanceKm: number,
  config: DeliveryFeeConfig = DEFAULT_DELIVERY_FEE_CONFIG,
): number {
  if (typeof distanceKm !== 'number' || !Number.isFinite(distanceKm) || distanceKm < 0) {
    throw new RangeError(`Invalid delivery distance: ${distanceKm}. Distance must be a non-negative finite number.`);
  }
  if (distanceKm <= 2) return config.upTo2Km;
  if (distanceKm <= 3) return config.upTo3Km;
  if (distanceKm <= 5) return config.upTo5Km;
  return config.after5Base + Math.ceil(distanceKm) * config.after5PerKm;
}

export function validateDeliveryFeeConfig(config: DeliveryFeeConfig): string | null {
  const isWholeInRange = (n: number) => Number.isInteger(n) && n >= 1 && n <= MAX_FEE_VALUE;
  if (!isWholeInRange(config.upTo2Km)) return 'Fee up to 2 km must be a whole number between ₹1 and ₹10,000.';
  if (!isWholeInRange(config.upTo3Km)) return 'Fee up to 3 km must be a whole number between ₹1 and ₹10,000.';
  if (!isWholeInRange(config.upTo5Km)) return 'Fee up to 5 km must be a whole number between ₹1 and ₹10,000.';
  if (config.after5Base < 0 || config.after5Base > MAX_FEE_VALUE || !Number.isInteger(config.after5Base)) {
    return 'After-5 km base must be a whole number between 0 and 10,000.';
  }
  if (config.after5PerKm <= 0 || config.after5PerKm > MAX_FEE_VALUE || !Number.isInteger(config.after5PerKm)) {
    return 'After-5 km per-km rate must be at least ₹1 and at most ₹10,000.';
  }
  if (config.upTo2Km > config.upTo3Km || config.upTo3Km > config.upTo5Km) {
    return 'Fee slabs must be monotonic (non-decreasing): upTo2Km ≤ upTo3Km ≤ upTo5Km.';
  }
  return null;
}

export function deliveryFeeConfigFromRow(
  row: Record<string, unknown> | null | undefined,
): DeliveryFeeConfig {
  if (!row) return { ...DEFAULT_DELIVERY_FEE_CONFIG };
  return {
    upTo2Km: pick(row.delivery_fee_upto_2_km, DEFAULT_DELIVERY_FEE_CONFIG.upTo2Km),
    upTo3Km: pick(row.delivery_fee_upto_3_km, DEFAULT_DELIVERY_FEE_CONFIG.upTo3Km),
    upTo5Km: pick(row.delivery_fee_upto_5_km, DEFAULT_DELIVERY_FEE_CONFIG.upTo5Km),
    after5Base: pick(row.delivery_fee_after_5_base, DEFAULT_DELIVERY_FEE_CONFIG.after5Base),
    after5PerKm: pick(row.delivery_fee_after_5_per_km, DEFAULT_DELIVERY_FEE_CONFIG.after5PerKm),
  };
}
