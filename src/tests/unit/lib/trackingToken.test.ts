import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  signTrackingToken,
  verifyTrackingToken,
  buildTrackingUrl,
  getTrackingBaseUrl,
} from '@/lib/trackingToken';
import { signCustomerSession } from '@/lib/auth';

describe('trackingToken (VC-2.3)', () => {
  const ORDER_ID = '123e4567-e89b-12d3-a456-426614174000';

  beforeEach(() => {
    vi.stubEnv('JWT_SECRET', 'test-jwt-secret-must-be-at-least-32-chars-long');
    vi.stubEnv('NEXT_PUBLIC_RESTO_APP_URL', 'https://resto.example.com');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('signs and verifies a valid tracking token for an order id', async () => {
    const token = await signTrackingToken(ORDER_ID);
    expect(typeof token).toBe('string');

    const result = await verifyTrackingToken(token);
    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.orderId).toBe(ORDER_ID);
    }
  });

  it('rejects an empty or invalid order id during signing', async () => {
    await expect(signTrackingToken('')).rejects.toThrow('orderId must be a non-empty string');
    await expect(signTrackingToken(null as unknown as string)).rejects.toThrow('orderId must be a non-empty string');
  });

  it('rejects tampered tokens', async () => {
    const token = await signTrackingToken(ORDER_ID);
    const tampered = token.slice(0, -5) + 'abcde';

    const result = await verifyTrackingToken(tampered);
    expect(result.valid).toBe(false);
  });

  it('rejects customer session tokens used as tracking tokens', async () => {
    const customerToken = await signCustomerSession('+919123456789', [ORDER_ID]);
    const result = await verifyTrackingToken(customerToken);
    expect(result.valid).toBe(false);
  });

  it('rejects expired tracking tokens (30 days + 1 second)', async () => {
    vi.useFakeTimers();
    const token = await signTrackingToken(ORDER_ID);

    // Advance 30 days + 1 second
    vi.advanceTimersByTime((30 * 24 * 60 * 60 + 1) * 1000);

    const result = await verifyTrackingToken(token);
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.error).toMatch(/exp|expired/i);
    }
  });

  it('buildTrackingUrl generates absolute URL matching /t/{token}', async () => {
    const url = await buildTrackingUrl(ORDER_ID);
    expect(url).toBeDefined();
    expect(url).toMatch(/^https:\/\/resto\.example\.com\/t\/.+/);

    const token = url!.split('/t/')[1];
    const verified = await verifyTrackingToken(token);
    expect(verified.valid).toBe(true);
    if (verified.valid) {
      expect(verified.orderId).toBe(ORDER_ID);
    }
  });

  it('getTrackingBaseUrl falls back to first https allowed origin', () => {
    vi.stubEnv('NEXT_PUBLIC_RESTO_APP_URL', '');
    vi.stubEnv('NEXT_PUBLIC_ALLOWED_ORIGINS', 'http://localhost:3000, https://prod.example.com');

    expect(getTrackingBaseUrl()).toBe('https://prod.example.com');
  });

  it('returns null when no valid base URL is configured in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_RESTO_APP_URL', '');
    vi.stubEnv('NEXT_PUBLIC_ALLOWED_ORIGINS', '');

    expect(getTrackingBaseUrl()).toBeNull();
    const url = await buildTrackingUrl(ORDER_ID);
    expect(url).toBeNull();
  });
});
