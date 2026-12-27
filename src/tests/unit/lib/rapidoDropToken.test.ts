import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SignJWT, decodeJwt } from 'jose';
import {
  RAPIDO_DROP_TTL_SECONDS,
  signRapidoDropToken,
  verifyRapidoDropToken,
  getRapidoDropBaseUrl,
  isRapidoDropEligible,
} from '@/lib/rapidoDropToken';
import { getRoleSecret, JWT_ISSUER, ROLE_AUDIENCE } from '@/lib/jwtSecrets';

const ORDER_ID = '123e4567-e89b-12d3-a456-426614174000';
const TENANT_ID = '987e6543-e21b-12d3-a456-426614174999';
const JWT_SECRET = 'test-jwt-secret-must-be-at-least-32-chars-long';

describe('rapidoDropToken', () => {
  beforeEach(() => {
    vi.stubEnv('JWT_SECRET', JWT_SECRET);
    vi.stubEnv('JWT_RAPIDO_DROP_SECRET', '');
    vi.stubEnv('JWT_TRACKING_SECRET', '');
    vi.stubEnv('NEXT_PUBLIC_RESTO_APP_URL', 'https://resto.example.com');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it('signs and verifies a token carrying order_id and restaurant_id with a 30 minute expiry', async () => {
    vi.useFakeTimers();
    const now = new Date('2026-12-21T10:00:00.000Z');
    vi.setSystemTime(now);

    const { token, expiresAt } = await signRapidoDropToken(ORDER_ID, TENANT_ID);

    expect(typeof token).toBe('string');
    expect(RAPIDO_DROP_TTL_SECONDS).toBe(1800);
    expect(expiresAt).toBe(new Date(now.getTime() + 1_800_000).toISOString());

    const payload = decodeJwt(token);
    expect(payload.role).toBe('rapido-drop');
    expect(payload.scope).toBe('rapido-drop');
    expect(payload.order_id).toBe(ORDER_ID);
    expect(payload.restaurant_id).toBe(TENANT_ID);
    expect(payload.aud).toBe('go4bite:rapido-drop');
    expect(payload.iss).toBe('go4bite');
    expect(Number(payload.exp) - Number(payload.iat)).toBe(1800);
    expect(Object.keys(payload).sort()).toEqual(
      ['aud', 'exp', 'iat', 'iss', 'order_id', 'restaurant_id', 'role', 'scope'].sort(),
    );

    const result = await verifyRapidoDropToken(token);
    expect(result).toEqual({ valid: true, orderId: ORDER_ID, restaurantId: TENANT_ID });
  });

  it('rejects empty or non-string orderId or restaurantId when signing', async () => {
    await expect(signRapidoDropToken('', TENANT_ID)).rejects.toThrow(
      'orderId must be a non-empty string',
    );
    await expect(signRapidoDropToken(null as unknown as string, TENANT_ID)).rejects.toThrow(
      'orderId must be a non-empty string',
    );
    await expect(signRapidoDropToken(ORDER_ID, '')).rejects.toThrow(
      'restaurantId must be a non-empty string',
    );
    await expect(signRapidoDropToken(ORDER_ID, null as unknown as string)).rejects.toThrow(
      'restaurantId must be a non-empty string',
    );
  });

  it('rejects empty, malformed, and tampered tokens', async () => {
    expect((await verifyRapidoDropToken('')).valid).toBe(false);
    expect((await verifyRapidoDropToken('not-a-jwt')).valid).toBe(false);

    const { token } = await signRapidoDropToken(ORDER_ID, TENANT_ID);
    const tampered = token.slice(0, -5) + 'abcde';
    expect((await verifyRapidoDropToken(tampered)).valid).toBe(false);
  });

  it('rejects an expired token after 30 minutes', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-21T10:00:00.000Z'));
    const { token } = await signRapidoDropToken(ORDER_ID, TENANT_ID);

    vi.advanceTimersByTime(1_799_000);
    expect((await verifyRapidoDropToken(token)).valid).toBe(true);

    vi.advanceTimersByTime(2_000);
    const result = await verifyRapidoDropToken(token);
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.error).toMatch(/exp|expired/i);
    }
  });

  it('rejects tokens signed under another role key', async () => {
    const { signTrackingToken } = await import('@/lib/trackingToken');
    const trackingToken = await signTrackingToken(ORDER_ID, TENANT_ID);
    expect((await verifyRapidoDropToken(trackingToken)).valid).toBe(false);
  });

  it('rejects tokens with wrong role, scope, audience, issuer, or missing order_id/restaurant_id', async () => {
    const secret = getRoleSecret('rapido-drop');
    const sign = (claims: Record<string, unknown>, aud: string, iss: string) =>
      new SignJWT(claims)
        .setProtectedHeader({ alg: 'HS256' })
        .setIssuer(iss)
        .setAudience(aud)
        .setIssuedAt()
        .setExpirationTime('10m')
        .sign(secret);

    const wrongRole = await sign(
      { role: 'admin', scope: 'rapido-drop', order_id: ORDER_ID, restaurant_id: TENANT_ID },
      ROLE_AUDIENCE['rapido-drop'],
      JWT_ISSUER,
    );
    const wrongScope = await sign(
      { role: 'rapido-drop', scope: 'track', order_id: ORDER_ID, restaurant_id: TENANT_ID },
      ROLE_AUDIENCE['rapido-drop'],
      JWT_ISSUER,
    );
    const wrongAudience = await sign(
      { role: 'rapido-drop', scope: 'rapido-drop', order_id: ORDER_ID, restaurant_id: TENANT_ID },
      ROLE_AUDIENCE.tracking,
      JWT_ISSUER,
    );
    const wrongIssuer = await sign(
      { role: 'rapido-drop', scope: 'rapido-drop', order_id: ORDER_ID, restaurant_id: TENANT_ID },
      ROLE_AUDIENCE['rapido-drop'],
      'someone-else',
    );
    const missingOrderId = await sign(
      { role: 'rapido-drop', scope: 'rapido-drop', restaurant_id: TENANT_ID },
      ROLE_AUDIENCE['rapido-drop'],
      JWT_ISSUER,
    );
    const missingRestaurantId = await sign(
      { role: 'rapido-drop', scope: 'rapido-drop', order_id: ORDER_ID },
      ROLE_AUDIENCE['rapido-drop'],
      JWT_ISSUER,
    );

    expect((await verifyRapidoDropToken(wrongRole)).valid).toBe(false);
    expect((await verifyRapidoDropToken(wrongScope)).valid).toBe(false);
    expect((await verifyRapidoDropToken(wrongAudience)).valid).toBe(false);
    expect((await verifyRapidoDropToken(wrongIssuer)).valid).toBe(false);
    expect((await verifyRapidoDropToken(missingOrderId)).valid).toBe(false);
    expect((await verifyRapidoDropToken(missingRestaurantId)).valid).toBe(false);
  });

  it('uses the dedicated JWT_RAPIDO_DROP_SECRET override when configured', async () => {
    const { token } = await signRapidoDropToken(ORDER_ID, TENANT_ID);

    vi.stubEnv('JWT_RAPIDO_DROP_SECRET', 'dedicated-rapido-drop-secret-override-32chars');
    expect((await verifyRapidoDropToken(token)).valid).toBe(false);

    const { token: overrideToken } = await signRapidoDropToken(ORDER_ID, TENANT_ID);
    expect((await verifyRapidoDropToken(overrideToken)).valid).toBe(true);

    vi.stubEnv('JWT_RAPIDO_DROP_SECRET', '');
    expect((await verifyRapidoDropToken(overrideToken)).valid).toBe(false);
  });

  it('resolves the app base URL like the tracking helper', () => {
    expect(getRapidoDropBaseUrl()).toBe('https://resto.example.com');

    vi.stubEnv('NEXT_PUBLIC_RESTO_APP_URL', 'https://resto.example.com/');
    expect(getRapidoDropBaseUrl()).toBe('https://resto.example.com');

    vi.stubEnv('NEXT_PUBLIC_RESTO_APP_URL', '');
    vi.stubEnv('NEXT_PUBLIC_ALLOWED_ORIGINS', 'http://localhost:3000, https://prod.example.com');
    expect(getRapidoDropBaseUrl()).toBe('https://prod.example.com');

    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_ALLOWED_ORIGINS', '');
    expect(getRapidoDropBaseUrl()).toBeNull();
  });

  it('is eligible only for preparing/ready orders with no rider, ignoring rapido_booked_at', () => {
    expect(isRapidoDropEligible({ order_status: 'preparing', rider_id: null })).toBe(true);
    expect(isRapidoDropEligible({ order_status: 'ready', rider_id: null })).toBe(true);
    expect(
      isRapidoDropEligible({
        order_status: 'preparing',
        rider_id: null,
        rapido_booked_at: '2026-12-21T10:00:00.000Z',
      }),
    ).toBe(true);

    expect(isRapidoDropEligible({ order_status: 'preparing', rider_id: 'rider-1' })).toBe(false);
    expect(isRapidoDropEligible({ order_status: 'ready', rider_id: 'rider-1' })).toBe(false);
    expect(isRapidoDropEligible({ order_status: 'confirmed', rider_id: null })).toBe(false);
    expect(isRapidoDropEligible({ order_status: 'out_for_delivery', rider_id: null })).toBe(false);
    expect(isRapidoDropEligible({ order_status: 'delivered', rider_id: null })).toBe(false);
    expect(isRapidoDropEligible({ order_status: 'cancelled', rider_id: null })).toBe(false);
    expect(isRapidoDropEligible({ order_status: null, rider_id: null })).toBe(false);
    expect(
      isRapidoDropEligible({
        order_status: 'preparing',
        rider_id: null,
        deleted_at: '2026-12-21T10:00:00.000Z',
      }),
    ).toBe(false);
  });
});
