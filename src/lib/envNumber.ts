import { logger } from '@/lib/logger';

export function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed) || parsed < 0) {
    logger.warn(`[env] invalid ${name}, falling back to ${fallback}`);
    return fallback;
  }
  return parsed;
}

export function envFloat(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number.parseFloat(raw);
  if (Number.isNaN(parsed) || parsed < 0) {
    logger.warn(`[env] invalid ${name}, falling back to ${fallback}`);
    return fallback;
  }
  return parsed;
}
