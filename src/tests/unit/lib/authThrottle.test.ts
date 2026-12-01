import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  consumeAuthAttempt,
  clearAuthAttempts,
  getHashedPhoneThrottleKey,
  ADMIN_LOGIN_IP_POLICY,
  ADMIN_LOGIN_GLOBAL_POLICY,
  RIDER_LOGIN_PHONE_POLICY,
  RIDER_LOGIN_IP_POLICY,
  RIDER_LOGIN_GLOBAL_POLICY,
  ADMIN_TOTP_IP_POLICY,
  ADMIN_TOTP_GLOBAL_POLICY,
  ADMIN_TOTP_ENROLL_IP_POLICY,
} from '@/lib/authThrottle';
import { supabaseAdmin } from '@/lib/supabaseAdmin';

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    rpc: vi.fn(),
  },
}));

describe('authThrottle', () => {
  const mockRpc = vi.mocked(supabaseAdmin.rpc);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('policy exports', () => {
    it('exports all standard policies matching specification', () => {
      expect(ADMIN_LOGIN_IP_POLICY).toEqual({ limit: 5, windowSeconds: 900, lockSeconds: 900 });
      expect(ADMIN_LOGIN_GLOBAL_POLICY).toEqual({ limit: 50, windowSeconds: 900, lockSeconds: 300 });
      expect(RIDER_LOGIN_PHONE_POLICY).toEqual({ limit: 5, windowSeconds: 900, lockSeconds: 900 });
      expect(RIDER_LOGIN_IP_POLICY).toEqual({ limit: 10, windowSeconds: 900, lockSeconds: 900 });
      expect(RIDER_LOGIN_GLOBAL_POLICY).toEqual({ limit: 50, windowSeconds: 900, lockSeconds: 900 });
      expect(ADMIN_TOTP_IP_POLICY).toEqual({ limit: 5, windowSeconds: 900, lockSeconds: 900 });
      expect(ADMIN_TOTP_GLOBAL_POLICY).toEqual({ limit: 50, windowSeconds: 900, lockSeconds: 300 });
      expect(ADMIN_TOTP_ENROLL_IP_POLICY).toEqual({ limit: 5, windowSeconds: 900, lockSeconds: 900 });
    });
  });

  describe('getHashedPhoneThrottleKey', () => {
    it('produces deterministic HMAC and normalizes phone number', () => {
      const key1 = getHashedPhoneThrottleKey('rider:login:phone', '+91 (912) 345-6789');
      const key2 = getHashedPhoneThrottleKey('rider:login:phone', '919123456789');
      const key3 = getHashedPhoneThrottleKey('rider:login:phone', '919123456788');

      expect(key1).toBe(key2);
      expect(key1).not.toBe(key3);
      expect(key1.startsWith('rider:login:phone:')).toBe(true);

      // Verify phone number is not exposed in key
      expect(key1.includes('9123456789')).toBe(false);
      expect(key1.includes('919123456789')).toBe(false);
    });

    it('handles empty or non-digit phone gracefully', () => {
      const key = getHashedPhoneThrottleKey('prefix', '');
      expect(key.startsWith('prefix:')).toBe(true);
    });
  });

  describe('consumeAuthAttempt', () => {
    it('returns allowed result when RPC succeeds with remaining attempts', async () => {
      (mockRpc as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
        data: [{ allowed: true, remaining: 4, retry_after_seconds: 0 }],
        error: null,
      });

      const res = await consumeAuthAttempt('test-key', ADMIN_LOGIN_IP_POLICY);

      expect(mockRpc).toHaveBeenCalledWith('consume_auth_attempt', {
        p_key: 'test-key',
        p_limit: 5,
        p_window_seconds: 900,
        p_lock_seconds: 900,
      });
      expect(res).toEqual({
        allowed: true,
        remaining: 4,
        retryAfterSeconds: 0,
      });
    });

    it('handles single object response from RPC (not array)', async () => {
      (mockRpc as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
        data: { allowed: true, remaining: 2, retry_after_seconds: 0 },
        error: null,
      });

      const res = await consumeAuthAttempt('test-key', ADMIN_LOGIN_IP_POLICY);
      expect(res).toEqual({
        allowed: true,
        remaining: 2,
        retryAfterSeconds: 0,
      });
    });

    it('returns denied result when lock is active or limit exceeded', async () => {
      (mockRpc as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
        data: [{ allowed: false, remaining: 0, retry_after_seconds: 900 }],
        error: null,
      });

      const res = await consumeAuthAttempt('test-key', ADMIN_LOGIN_IP_POLICY);
      expect(res).toEqual({
        allowed: false,
        remaining: 0,
        retryAfterSeconds: 900,
      });
      expect(res.unavailable).toBeUndefined();
    });

    it('fails closed when RPC returns error', async () => {
      (mockRpc as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
        data: null,
        error: { message: 'Database connection failed' },
      });

      const res = await consumeAuthAttempt('test-key', ADMIN_LOGIN_IP_POLICY);
      expect(res).toEqual({
        allowed: false,
        remaining: 0,
        retryAfterSeconds: 900,
        unavailable: true,
      });
    });

    it('fails closed when RPC throws an exception', async () => {
      (mockRpc as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('Network error')
      );

      const res = await consumeAuthAttempt('test-key', ADMIN_LOGIN_IP_POLICY);
      expect(res).toEqual({
        allowed: false,
        remaining: 0,
        retryAfterSeconds: 900,
        unavailable: true,
      });
    });

    it('fails closed when RPC returns invalid/missing data', async () => {
      (mockRpc as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
        data: [],
        error: null,
      });

      const res = await consumeAuthAttempt('test-key', ADMIN_LOGIN_IP_POLICY);
      expect(res).toEqual({
        allowed: false,
        remaining: 0,
        retryAfterSeconds: 900,
        unavailable: true,
      });
    });
  });

  describe('clearAuthAttempts', () => {
    it('calls clear_auth_attempts for a single key', async () => {
      (mockRpc as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
        data: null,
        error: null,
      });

      await clearAuthAttempts('key-1');

      expect(mockRpc).toHaveBeenCalledTimes(1);
      expect(mockRpc).toHaveBeenCalledWith('clear_auth_attempts', {
        p_key: 'key-1',
      });
    });

    it('calls clear_auth_attempts for multiple keys in array', async () => {
      (mockRpc as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
        data: null,
        error: null,
      });

      await clearAuthAttempts(['key-1', 'key-2', 'key-3']);

      expect(mockRpc).toHaveBeenCalledTimes(3);
      expect(mockRpc).toHaveBeenCalledWith('clear_auth_attempts', { p_key: 'key-1' });
      expect(mockRpc).toHaveBeenCalledWith('clear_auth_attempts', { p_key: 'key-2' });
      expect(mockRpc).toHaveBeenCalledWith('clear_auth_attempts', { p_key: 'key-3' });
    });

    it('handles RPC errors and exceptions gracefully without throwing', async () => {
      (mockRpc as unknown as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ data: null, error: { message: 'DB error' } })
        .mockRejectedValueOnce(new Error('Network timeout'));

      await expect(clearAuthAttempts(['key-err-1', 'key-err-2'])).resolves.not.toThrow();
    });
  });
});
