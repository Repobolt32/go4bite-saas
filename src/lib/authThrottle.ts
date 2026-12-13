import { createHmac } from 'crypto';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { logger } from '@/lib/logger';

export interface ThrottlePolicy {
  limit: number;
  windowSeconds: number;
  lockSeconds: number;
}

export const ADMIN_LOGIN_IP_POLICY: ThrottlePolicy = {
  limit: 5,
  windowSeconds: 900,
  lockSeconds: 900,
};

export const ADMIN_LOGIN_GLOBAL_POLICY: ThrottlePolicy = {
  limit: 50,
  windowSeconds: 900,
  lockSeconds: 300,
};

// S4-02: per-account login throttling (hashed email) so credential stuffing is
// bounded even when it spreads across IPs.
export const ADMIN_LOGIN_ACCOUNT_POLICY: ThrottlePolicy = {
  limit: 5,
  windowSeconds: 900,
  lockSeconds: 900,
};

export const RIDER_LOGIN_PHONE_POLICY: ThrottlePolicy = {
  limit: 5,
  windowSeconds: 900,
  lockSeconds: 900,
};

export const RIDER_LOGIN_IP_POLICY: ThrottlePolicy = {
  limit: 10,
  windowSeconds: 900,
  lockSeconds: 900,
};

export const RIDER_LOGIN_GLOBAL_POLICY: ThrottlePolicy = {
  limit: 50,
  windowSeconds: 900,
  lockSeconds: 900,
};

export const ADMIN_TOTP_IP_POLICY: ThrottlePolicy = {
  limit: 5,
  windowSeconds: 900,
  lockSeconds: 900,
};

export const ADMIN_TOTP_GLOBAL_POLICY: ThrottlePolicy = {
  limit: 50,
  windowSeconds: 900,
  lockSeconds: 300,
};

export const ADMIN_TOTP_ENROLL_IP_POLICY: ThrottlePolicy = {
  limit: 5,
  windowSeconds: 900,
  lockSeconds: 900,
};

export function tenantScopedThrottleKey(
  tenantId: string | null | undefined,
  baseKey: string
): string {
  return tenantId ? `tenant:${tenantId}:${baseKey}` : baseKey;
}

export function getHashedPhoneThrottleKey(
  prefix: string,
  phone: string,
  tenantId?: string | null
): string {
  const normalized = (phone || '').replace(/\D/g, '');
  const secret =
    process.env.AUTH_THROTTLE_SECRET ||
    process.env.JWT_SECRET ||
    'auth-throttle-fallback-secret';
  const hmacHex = createHmac('sha256', secret).update(normalized).digest('hex');
  return tenantScopedThrottleKey(tenantId, `${prefix}:${hmacHex}`);
}

export interface ConsumeAuthAttemptResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
  unavailable?: boolean;
}

type UntypedSupabaseClient = {
  rpc: (
    fn: string,
    params: Record<string, unknown>
  ) => Promise<{ data: unknown; error: unknown }>;
};

export async function consumeAuthAttempt(
  key: string,
  policy: ThrottlePolicy
): Promise<ConsumeAuthAttemptResult> {
  try {
    const client = supabaseAdmin as unknown as UntypedSupabaseClient;
    const { data, error } = await client.rpc('consume_auth_attempt', {
      p_key: key,
      p_limit: policy.limit,
      p_window_seconds: policy.windowSeconds,
      p_lock_seconds: policy.lockSeconds,
    });

    if (error) {
      logger.warn('[authThrottle] consume_auth_attempt RPC error', {
        error: (error as Error)?.message || String(error),
      });
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: policy.lockSeconds,
        unavailable: true,
      };
    }

    const row = (Array.isArray(data) ? data[0] : data) as
      | { allowed?: boolean; remaining?: number; retry_after_seconds?: number }
      | null
      | undefined;

    if (!row || typeof row.allowed !== 'boolean') {
      logger.warn('[authThrottle] consume_auth_attempt returned unexpected data format');
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: policy.lockSeconds,
        unavailable: true,
      };
    }

    return {
      allowed: row.allowed,
      remaining: typeof row.remaining === 'number' ? row.remaining : 0,
      retryAfterSeconds:
        typeof row.retry_after_seconds === 'number' ? row.retry_after_seconds : 0,
    };
  } catch (err) {
    logger.warn('[authThrottle] consume_auth_attempt caught exception', {
      error: (err as Error)?.message || String(err),
    });
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: policy.lockSeconds,
      unavailable: true,
    };
  }
}

export async function clearAuthAttempts(keys: string | string[]): Promise<void> {
  const keyList = Array.isArray(keys) ? keys : [keys];
  const client = supabaseAdmin as unknown as UntypedSupabaseClient;

  await Promise.all(
    keyList.map(async (key) => {
      try {
        const { error } = await client.rpc('clear_auth_attempts', {
          p_key: key,
        });
        if (error) {
          logger.warn('[authThrottle] clear_auth_attempts error', {
            error: (error as Error)?.message || String(error),
          });
        }
      } catch (err) {
        logger.warn('[authThrottle] clear_auth_attempts caught exception', {
          error: (err as Error)?.message || String(err),
        });
      }
    })
  );
}
