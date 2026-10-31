import { createHash, timingSafeEqual } from 'crypto';

export interface CronAuthResult {
  ok: boolean;
  status: 200 | 401 | 503;
  error?: string;
}

/**
 * VC-3.6: an unconfigured CRON_SECRET must fail LOUDLY. Returning a plain 401
 * makes a missing secret indistinguishable from a wrong one, so refund/settlement
 * crons silently black-hole and no one is alerted. A missing secret is a
 * configuration error (503) surfaced in /api/health as `degraded`.
 */
export function checkCronAuth(req: Request): CronAuthResult {
  const expected = process.env.CRON_SECRET;
  if (!expected) {
    return {
      ok: false,
      status: 503,
      error: 'CRON_SECRET is not configured — cron jobs are disabled (fail-closed).',
    };
  }
  // Vercel Cron sends `Authorization: Bearer $CRON_SECRET` automatically.
  // Keep x-cron-secret for manual/self-hosted callers.
  const bearer = req.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1]?.trim();
  const got = req.headers.get('x-cron-secret') ?? bearer ?? null;
  if (!got || !timingSafeSecretCompare(got, expected)) {
    return { ok: false, status: 401, error: 'Unauthorized' };
  }
  return { ok: true, status: 200 };
}

export function isCronAuthorized(req: Request): boolean {
  return checkCronAuth(req).ok;
}

export function getCronConfigStatus(): { configured: boolean; degraded: boolean; reason?: string } {
  const raw = process.env.CRON_SECRET;
  const configured = typeof raw === 'string' && raw.trim() !== '';
  return configured
    ? { configured: true, degraded: false }
    : {
        configured: false,
        degraded: true,
        reason: 'CRON_SECRET is not set — refund/settlement crons cannot run.',
      };
}

function timingSafeSecretCompare(a: string, b: string): boolean {
  const hashA = createHash('sha256').update(a).digest();
  const hashB = createHash('sha256').update(b).digest();
  return timingSafeEqual(hashA, hashB);
}
