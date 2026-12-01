import { createHash } from 'crypto';
import { logger } from '@/lib/logger';

export type BreachCheckResult = 'breached' | 'safe' | 'unavailable';

export async function checkBreachedPassword(
  password: string
): Promise<BreachCheckResult> {
  if (process.env.PASSWORD_BREACH_CHECK === 'off') {
    return 'safe';
  }

  try {
    const hash = createHash('sha1').update(password).digest('hex').toUpperCase();
    const prefix = hash.slice(0, 5);
    const suffix = hash.slice(5);

    const res = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
      headers: {
        'Add-Padding': 'true',
        'User-Agent': 'resto-password-policy',
      },
      signal: AbortSignal.timeout(2500),
    });

    if (!res.ok) {
      logger.warn('[breachedPassword] upstream returned non-200 status', {
        status: res.status,
      });
      return 'unavailable';
    }

    const text = await res.text();
    const lines = text.split(/\r?\n/);
    const targetPrefix = `${suffix}:`;

    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.toUpperCase().startsWith(targetPrefix)) {
        const countStr = trimmed.slice(targetPrefix.length);
        const count = parseInt(countStr, 10);
        if (!isNaN(count) && count > 0) {
          return 'breached';
        }
      }
    }

    return 'safe';
  } catch (err) {
    logger.warn('[breachedPassword] breach check failed:', {
      error: (err as Error)?.message || String(err),
    });
    return 'unavailable';
  }
}
