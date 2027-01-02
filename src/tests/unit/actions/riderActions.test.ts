import { describe, it, expect, vi, beforeEach } from 'vitest';

// Hoisted mock functions
const mocks = vi.hoisted(() => ({
  mockSelect: vi.fn(),
  mockSingle: vi.fn(),
  mockMaybeSingle: vi.fn(),
  mockEq: vi.fn(),
  mockIs: vi.fn(),
  mockIn: vi.fn(),
  mockNot: vi.fn(),
  mockGte: vi.fn(),
  mockLte: vi.fn(),
  mockOrder: vi.fn(),
  mockLimit: vi.fn(),
  mockInsert: vi.fn(),
  mockUpdate: vi.fn(),
  mockUpsert: vi.fn(),
  mockDelete: vi.fn(),
  mockLt: vi.fn(),
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockVerifyAdminSession: vi.fn(),
  mockVerifyRiderToken: vi.fn(),
}));

const distanceMocks = vi.hoisted(() => ({
  getGoogleMapsRouteData: vi.fn(),
  getGoogleMapsTripRouteData: vi.fn(),
  getGoogleMapsRouteMatrixData: vi.fn(),
  fetchRoutePolyline: vi.fn(),
}));

const writeMocks = vi.hoisted(() => ({ recordRiderLocation: vi.fn() }));

vi.mock('@/lib/riderLocationWrite', () => ({
  recordRiderLocation: writeMocks.recordRiderLocation,
}));

const routeMocks = vi.hoisted(() => ({ ensureOrderRoutePolyline: vi.fn().mockResolvedValue(null) }));

vi.mock('@/lib/orderRoute', () => ({
  ensureOrderRoutePolyline: routeMocks.ensureOrderRoutePolyline,
}));

const revalidateMocks = vi.hoisted(() => ({
  revalidatePath: vi.fn(),
}));

const validationMocks = vi.hoisted(() => ({
  getRestoCoordinates: vi.fn().mockReturnValue({ lat: 24.79, lng: 85.01 }),
  isValidUUID: (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
  isValidLatLng: (lat: unknown, lng: unknown) =>
    typeof lat === 'number' &&
    Number.isFinite(lat) &&
    typeof lng === 'number' &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180,
}));

const cookiesMocks = vi.hoisted(() => ({
  set: vi.fn(),
  get: vi.fn(),
}));

vi.mock('next/headers', () => ({
  cookies: () => cookiesMocks,
  headers: vi.fn(async () => ({ get: () => '127.0.0.1' })),
}));

const authMocks = vi.hoisted(() => ({
  signRiderSession: vi.fn().mockResolvedValue('signed_token_123'),
  verifyRiderSession: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.mockVerifyAdminSession,
  verifyRiderToken: mocks.mockVerifyRiderToken,
  verifyRiderSession: authMocks.verifyRiderSession,
  signRiderSession: authMocks.signRiderSession,
}));

vi.mock('@/lib/riderPayoutConfig', () => ({
  getRiderPayoutConfig: vi.fn().mockResolvedValue({
    perKmRate: 12,
  }),
}));

vi.mock('@/lib/batchingConfig', () => ({
  isAutomaticBatchingEnabled: vi.fn().mockResolvedValue(true),
  batchingEnabledFromRow: vi.fn().mockReturnValue(true),
  DEFAULT_BATCHING_ENABLED: true,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
    rpc: mocks.mockRpc,
  },
}));

vi.mock('@/lib/requestTenant', () => ({
  getRequestTenant: vi.fn(async () => ({
    kind: 'path',
    tenant: { id: 'tenant-1', slug: 'tenant-1', name: 'Tenant 1', status: 'active' },
  })),
  resolveOrderTenant: vi.fn(async () => ({ tenantId: 'tenant-1', source: 'path' })),
}));

vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: distanceMocks.getGoogleMapsRouteData,
  getGoogleMapsTripRouteData: distanceMocks.getGoogleMapsTripRouteData,
  getGoogleMapsRouteMatrixData: distanceMocks.getGoogleMapsRouteMatrixData,
}));

vi.mock('@/lib/routePolyline', () => ({
  fetchRoutePolyline: distanceMocks.fetchRoutePolyline,
}));

vi.mock('@/lib/validation', () => ({
  getRestoCoordinates: validationMocks.getRestoCoordinates,
  isValidUUID: validationMocks.isValidUUID,
  isValidLatLng: validationMocks.isValidLatLng,
}));

vi.mock('next/cache', () => ({
  revalidatePath: revalidateMocks.revalidatePath,
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn(() => ({ allowed: true, remaining: 9 })),
}));

vi.mock('bcryptjs', () => ({
  default: {
    compare: vi.fn(),
  },
}));


import {
  loginRider,
  logoutRider,
  getRiderSession,
  acceptOrder,
  startRiding,
  markOrderAsDeliveredRider,
  setRiderOnline,
  updateLocation,
  getRiderStats,
  getRiderActiveOrder,
  getRiderActiveOrders,
  getRiderPendingReturns,
  getUnassignedOrders,
  getOffersForRider,
  rejectOffer,
  OFFER_REJECT_COOLDOWN_SECONDS,
  getRider24HHistory,
  getRiderEarningHistory,
} from '@/app/actions/riderActions';

import { computeSettlementBreakdown } from '@/lib/riderPayout';
import { clearTripRouteCaches, matrixLegKey } from '@/lib/tripRouteCache';
import { clearBatchMatrixCaches } from '@/lib/batchMatrix';
import { estimateRoadRoute } from '@/lib/batch';

import bcrypt from 'bcryptjs';

interface AcceptOrderSuccess {
  success: boolean;
  distanceKm?: number | null;
  durationSeconds?: number | null;
  earning?: number;
  error?: string;
}

describe('riderActions', () => {
  const VALID_RIDER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const VALID_ORDER_ID = '11111111-2222-3333-4444-555555555555';
  const TENANT_A = '11111111-1111-4111-8111-111111111111';
  const TENANT_B = '22222222-2222-4222-8222-222222222222';

  beforeEach(() => {
    // Reset all mock functions to clear queued return values and call history
    mocks.mockSelect.mockReset();
    mocks.mockSingle.mockReset();
    mocks.mockMaybeSingle.mockReset();
    mocks.mockEq.mockReset();
    mocks.mockIs.mockReset();
    mocks.mockIn.mockReset();
    mocks.mockNot.mockReset();
    mocks.mockGte.mockReset();
    mocks.mockLte.mockReset();
    mocks.mockOrder.mockReset();
    mocks.mockLimit.mockReset();
    mocks.mockInsert.mockReset();
    mocks.mockUpdate.mockReset();
    mocks.mockUpsert.mockReset();
    mocks.mockDelete.mockReset();
    mocks.mockLt.mockReset();
    mocks.mockFrom.mockReset();
    mocks.mockRpc.mockReset();
    mocks.mockVerifyAdminSession.mockReset();
    mocks.mockVerifyRiderToken.mockReset();
    distanceMocks.getGoogleMapsRouteData.mockReset();
    distanceMocks.getGoogleMapsTripRouteData.mockReset();
    distanceMocks.getGoogleMapsRouteMatrixData.mockReset();
    distanceMocks.getGoogleMapsRouteMatrixData.mockResolvedValue(null);
    distanceMocks.fetchRoutePolyline.mockReset();
    distanceMocks.fetchRoutePolyline.mockResolvedValue(null);
    routeMocks.ensureOrderRoutePolyline.mockReset();
    routeMocks.ensureOrderRoutePolyline.mockResolvedValue(null);
    clearTripRouteCaches();
    clearBatchMatrixCaches();
    revalidateMocks.revalidatePath.mockReset();
    cookiesMocks.set.mockReset();
    cookiesMocks.get.mockReset();
    authMocks.signRiderSession.mockReset();
    authMocks.signRiderSession.mockResolvedValue('signed_token_123');
    authMocks.verifyRiderSession.mockReset();
    writeMocks.recordRiderLocation.mockReset();
    writeMocks.recordRiderLocation.mockResolvedValue({ success: true });

    // Default: admin session valid
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });

    // Default: rider token valid
    mocks.mockVerifyRiderToken.mockResolvedValue({
      success: true,
      session: { id: VALID_RIDER_ID, name: 'Test Rider', phone: '9999999999' },
    });

    // Mock bcrypt compare by default
    vi.spyOn(bcrypt, 'compare').mockResolvedValue(true as never);

    // Default chain that resolves most queries
    const chain = {
      select: mocks.mockSelect,
      insert: mocks.mockInsert,
      update: mocks.mockUpdate,
      upsert: mocks.mockUpsert,
      delete: mocks.mockDelete,
      eq: mocks.mockEq,
      is: mocks.mockIs,
      in: mocks.mockIn,
      not: mocks.mockNot,
      gte: mocks.mockGte,
      lte: mocks.mockLte,
      lt: mocks.mockLt,
      order: mocks.mockOrder,
      limit: mocks.mockLimit,
      single: mocks.mockSingle,
      maybeSingle: mocks.mockMaybeSingle,
    };

    mocks.mockFrom.mockReturnValue(chain);
    mocks.mockSelect.mockReturnValue(chain);
    mocks.mockInsert.mockReturnValue(chain);
    mocks.mockUpdate.mockReturnValue(chain);
    mocks.mockUpsert.mockReturnValue(chain);
    mocks.mockDelete.mockReturnValue(chain);
    mocks.mockEq.mockReturnValue(chain);
    mocks.mockIs.mockReturnValue(chain);
    mocks.mockIn.mockReturnValue(chain);
    mocks.mockNot.mockReturnValue(chain);
    mocks.mockGte.mockReturnValue(chain);
    mocks.mockLte.mockReturnValue(chain);
    mocks.mockLt.mockReturnValue(chain);
    mocks.mockOrder.mockReturnValue(chain);
    mocks.mockLimit.mockReturnValue(chain);
    // Default single: resolve with a valid rider for verifyRiderExists
    mocks.mockSingle.mockResolvedValue({ data: { id: VALID_RIDER_ID }, error: null });
    mocks.mockMaybeSingle.mockResolvedValue({ data: null, error: null });
    mocks.mockRpc.mockImplementation(async (fn: string) => {
      if (fn === 'consume_auth_attempt') {
        return { data: { allowed: true, remaining: 5, retry_after_seconds: 0 }, error: null };
      }
      return { error: null };
    });
  });

  const mockRiderQuery = {
    select: () => ({
      eq: () => ({
        eq: () => ({
          single: () => Promise.resolve({
            data: {
              id: VALID_RIDER_ID,
              rider_memberships: [{ id: 'membership-a', restaurant_id: TENANT_A, status: 'active' }],
            },
            error: null,
          })
        })
      })
    })
  };

  // VC-5.2: delivery now requires the rider's last known position at the drop.
  const mockRiderLocationQuery = {
    select: () => ({
      eq: () => ({
        single: () => Promise.resolve({
          data: {
            current_location: { lat: 24.79, lng: 85.01 },
            location_updated_at: new Date().toISOString(),
          },
          error: null,
        }),
      }),
    }),
  };

  const STALE_LOCATION_AGE_MS = 2 * 60 * 60 * 1000;

  const mockStaleRiderLocationQuery = {
    select: () => ({
      eq: () => ({
        single: () => Promise.resolve({
          data: {
            current_location: { lat: 24.79, lng: 85.01 },
            location_updated_at: new Date(Date.now() - STALE_LOCATION_AGE_MS).toISOString(),
          },
          error: null,
        }),
      }),
    }),
  };

  function mockCandidateQuery(data: unknown) {
    const chain: {
      is: () => typeof chain;
      eq: () => typeof chain;
      in: () => { order: () => Promise<{ data: unknown; error: null }> };
    } = {
      is: () => chain,
      eq: () => chain,
      in: () => ({ order: () => Promise.resolve({ data, error: null }) }),
    };
    return { select: () => chain };
  }

  /**
   * The rejection cooldown read goes through tenantDb, which adds a
   * restaurant_id predicate before the rider predicate. The builder is
   * thenable so `await ...eq(...).eq(...)` resolves.
   */
  function mockRejectionQuery(data: unknown) {
    const chain: Record<string, unknown> = {
      eq: () => chain,
    };
    chain.then = (resolve: (v: unknown) => void) => resolve({ data, error: null });
    return { select: () => chain };
  }

  // Helper: prepend verifyRiderExists mock to a mockFrom chain
  function mockRiderExists() {
    return mocks.mockFrom.mockReturnValueOnce(mockRiderQuery);
  }

  // ─── loginRider ───────────────────────────────────────────────────
  describe('loginRider', () => {
    it('should return rider data on valid credentials', async () => {
      const mockRider = { id: VALID_RIDER_ID, phone: '9999999999', name: 'Test Rider', password_hash: 'hashed_pw_123' };
      mocks.mockSingle.mockResolvedValueOnce({ data: mockRider, error: null });

      const result = await loginRider('9999999999', 'hashed_pw_123');

      expect(result.success).toBe(true);
      const { password_hash, ...expectedRider } = mockRider;
      expect(result.rider).toEqual(expectedRider);
      expect(result.token).toBe('signed_token_123');
      expect(mocks.mockFrom).toHaveBeenCalledWith('riders');
      expect(authMocks.signRiderSession).toHaveBeenCalledWith({
        id: VALID_RIDER_ID,
        name: 'Test Rider',
        phone: '9999999999',
      }, 0);
    });

    it('should return error on invalid credentials', async () => {
      mocks.mockSingle.mockResolvedValueOnce({ data: null, error: { message: 'not found' } });

      const result = await loginRider('9999999999', 'wrong_pw');

      expect(result.success).toBe(false);
      expect(result.error).toBe('Invalid phone or password');
    });

    it('should return error when rider is deactivated', async () => {
      const mockRider = { id: VALID_RIDER_ID, phone: '9999999999', name: 'Test Rider', password_hash: 'some_hash', is_active: false };
      mocks.mockSingle.mockResolvedValueOnce({ data: mockRider, error: null });

      const result = await loginRider('9999999999', 'test123');

      expect(result.success).toBe(false);
      expect(result.error).toBe('Rider account is deactivated');
    });

    it('should handle unexpected bcrypt errors gracefully', async () => {
      const mockRider = { id: VALID_RIDER_ID, phone: '9999999999', name: 'Test Rider', password_hash: 'some_hash' };
      mocks.mockSingle.mockResolvedValueOnce({ data: mockRider, error: null });
      vi.spyOn(bcrypt, 'compare').mockRejectedValueOnce(new Error('bcrypt internal error') as never);

      const result = await loginRider('9999999999', 'test123');

      expect(result.success).toBe(false);
      expect(result.error).toBe('Invalid phone or password');
    });

    it('should handle unexpected supabase query rejection gracefully', async () => {
      mocks.mockSingle.mockRejectedValueOnce(new Error('connection failed'));

      const result = await loginRider('9999999999', 'test123');

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it('should return error when rider has no password_hash field', async () => {
      const mockRider = { id: VALID_RIDER_ID, phone: '9999999999', name: 'Test Rider' };
      mocks.mockSingle.mockResolvedValueOnce({ data: mockRider, error: null });

      const result = await loginRider('9999999999', 'test123');

      expect(result.success).toBe(false);
      expect(result.error).toBe('Invalid phone or password');
    });

    it('should accept plaintext password and compare against stored hash via bcrypt', async () => {
      const mockRider = { id: VALID_RIDER_ID, phone: '9999999999', name: 'Test Rider', password_hash: '$2b$10$hashed' };
      mocks.mockSingle.mockResolvedValueOnce({ data: mockRider, error: null });
      vi.spyOn(bcrypt, 'compare').mockResolvedValueOnce(true as never);

      const result = await loginRider('9999999999', 'plaintext_password');

      expect(result.success).toBe(true);
      expect(bcrypt.compare).toHaveBeenCalledWith('plaintext_password', '$2b$10$hashed');
    });

    it('BUG-011: embeds the rider token_version epoch in the signed JWT', async () => {
      const mockRider = { id: VALID_RIDER_ID, phone: '9999999999', name: 'Test Rider', password_hash: 'hashed_pw_123', token_version: 42 };
      mocks.mockSingle.mockResolvedValueOnce({ data: mockRider, error: null });

      const result = await loginRider('9999999999', 'hashed_pw_123');

      expect(result.success).toBe(true);
      expect(authMocks.signRiderSession).toHaveBeenCalledWith(
        { id: VALID_RIDER_ID, name: 'Test Rider', phone: '9999999999' },
        42
      );
    });
  });

  // ─── logoutRider (BUG-011: server-side invalidation) ──────────────
  describe('logoutRider', () => {
    it('S4-04: revokes presence without bumping the global rider epoch', async () => {
      mocks.mockUpdate.mockReturnValueOnce({
        eq: () => Promise.resolve({ error: null }),
      });

      const result = await logoutRider(VALID_RIDER_ID);

      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith({ is_online: false });
      expect(mocks.mockUpdate).not.toHaveBeenCalledWith(
        expect.objectContaining({ token_version: expect.any(Number) })
      );
    });

    it('BUG-011: still returns success but skips the bump for invalid rider IDs', async () => {
      const result = await logoutRider('not-a-uuid');
      expect(result.success).toBe(false);
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });

    it('BUG-011: clears the httpOnly rider_session cookie on logout', async () => {
      mocks.mockUpdate.mockReturnValueOnce({
        eq: () => Promise.resolve({ error: null }),
      });

      const result = await logoutRider(VALID_RIDER_ID);

      expect(result.success).toBe(true);
      expect(cookiesMocks.set).toHaveBeenCalledWith('rider_session', '', expect.objectContaining({ httpOnly: true, maxAge: 0 }));
    });
  });

  // ─── BUG-011 (c): httpOnly cookie session, never localStorage ─────
  describe('BUG-011 rider cookie session', () => {
    it('loginRider sets the httpOnly rider_session cookie with the signed JWT', async () => {
      const mockRider = { id: VALID_RIDER_ID, phone: '9999999999', name: 'Test Rider', password_hash: 'hashed_pw_123' };
      mocks.mockSingle.mockResolvedValueOnce({ data: mockRider, error: null });

      await loginRider('9999999999', 'hashed_pw_123');

      expect(cookiesMocks.set).toHaveBeenCalledWith(
        'rider_session',
        'signed_token_123',
        expect.objectContaining({ httpOnly: true, sameSite: 'lax', path: '/' })
      );
    });

    it('loginRider failure does not set a cookie', async () => {
      mocks.mockSingle.mockResolvedValueOnce({ data: null, error: { message: 'not found' } });

      await loginRider('9999999999', 'wrong_pw');

      expect(cookiesMocks.set).not.toHaveBeenCalled();
    });

    it('getRiderSession returns rider + token from a valid httpOnly cookie', async () => {
      authMocks.verifyRiderSession.mockResolvedValueOnce({
        success: true,
        session: { id: VALID_RIDER_ID, name: 'Test Rider', phone: '9999999999' },
      });
      mocks.mockVerifyRiderToken.mockResolvedValueOnce({
        success: true,
        session: { id: VALID_RIDER_ID, name: 'Test Rider', phone: '9999999999' },
      });
      cookiesMocks.get.mockReturnValueOnce({ value: 'signed_token_123' });

      const result = await getRiderSession();

      expect(result.success).toBe(true);
      expect(result.rider).toEqual({
        id: VALID_RIDER_ID,
        name: 'Test Rider',
        phone: '9999999999',
        is_online: false,
        restaurantId: null,
      });
      expect(result.token).toBe('signed_token_123');
    });

    it('getRiderSession returns is_online: true when presence row is online', async () => {
      authMocks.verifyRiderSession.mockResolvedValueOnce({
        success: true,
        session: { id: VALID_RIDER_ID, name: 'Test Rider', phone: '9999999999' },
      });
      mocks.mockVerifyRiderToken.mockResolvedValueOnce({
        success: true,
        session: { id: VALID_RIDER_ID, name: 'Test Rider', phone: '9999999999' },
      });
      cookiesMocks.get.mockReturnValueOnce({ value: 'signed_token_123' });
      mocks.mockMaybeSingle.mockResolvedValueOnce({ data: { is_online: true }, error: null });

      const result = await getRiderSession();

      expect(result.success).toBe(true);
      expect(result.rider).toEqual({
        id: VALID_RIDER_ID,
        name: 'Test Rider',
        phone: '9999999999',
        is_online: true,
        restaurantId: null,
      });
      expect(result.token).toBe('signed_token_123');
    });

    it('getRiderSession returns the active membership tenant for tenant-keyed caches', async () => {
      authMocks.verifyRiderSession.mockResolvedValueOnce({
        success: true,
        session: { id: VALID_RIDER_ID, name: 'Test Rider', phone: '9999999999' },
      });
      mocks.mockVerifyRiderToken.mockResolvedValueOnce({
        success: true,
        session: { id: VALID_RIDER_ID, name: 'Test Rider', phone: '9999999999' },
      });
      cookiesMocks.get.mockReturnValueOnce({ value: 'signed_token_123' });
      mocks.mockMaybeSingle.mockResolvedValueOnce({
        data: {
          is_online: true,
          rider_memberships: [
            { id: 'membership-a', restaurant_id: TENANT_A, status: 'active' },
            { id: 'membership-old', restaurant_id: TENANT_B, status: 'disconnected' },
          ],
        },
        error: null,
      });

      const result = await getRiderSession();

      expect(result.success).toBe(true);
      expect(result.rider?.restaurantId).toBe(TENANT_A);
    });

    it('getRiderSession fails when there is no valid cookie session', async () => {
      authMocks.verifyRiderSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

      const result = await getRiderSession();

      expect(result.success).toBe(false);
      expect(result.rider).toBeUndefined();
      expect(result.token).toBeUndefined();
    });

    it('getRiderSession fails when the cookie token fails epoch/is_active verification', async () => {
      authMocks.verifyRiderSession.mockResolvedValueOnce({
        success: true,
        session: { id: VALID_RIDER_ID, name: 'Test Rider', phone: '9999999999' },
      });
      mocks.mockVerifyRiderToken.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

      const result = await getRiderSession();

      expect(result.success).toBe(false);
    });
  });

  // ─── acceptOrder ──────────────────────────────────────────────────
  describe('acceptOrder', () => {
    it('should reject when rider session is invalid', async () => {
      mocks.mockVerifyRiderToken.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
    });

    it('BUG-013: surfaces the DB cap trigger raise when the JS count raced past', async () => {
      const mockOrder = { distance_km: 2, duration_seconds: null, lat: null, lng: null, rider_earning: 40 };
      const mockRider = { phone: '8888888888' };

      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: null, restaurant_id: TENANT_A }, error: null }) }) }) }) // early check: rider_id is null
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockOrder, error: null }) }) }) }) // order details
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockRider, error: null }) }) }) }) // rider phone
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: null, error: null }) }) }) }) }) }) // JS count raced: saw < 2
        .mockReturnValueOnce({ // FCFS update rejected by trg_enforce_rider_active_cap
          update: () => ({
            eq: () => ({
              is: () => ({
                is: () => ({
                                    is: () => ({
in: () => ({
                    eq: () => ({
                      select: () => Promise.resolve({ data: null, error: { message: `Rider ${VALID_RIDER_ID} already has 2 active orders` } }),
                    }),
                  }),
                  }),
                }),
              }),
            }),
          }),
        });

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toContain('already has 2 active orders');
    });

    it('should reject when the session token is empty', async () => {
      mocks.mockVerifyRiderToken.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

      const result = await acceptOrder('', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
    });

    it('should reject when rider session ID does not match riderId param', async () => {
      mocks.mockVerifyRiderToken.mockResolvedValueOnce({
        success: true,
        session: { id: 'different-rider-id', name: 'Other', phone: '1111111111' },
      });

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized: rider session does not match');
    });

    it('should reject invalid UUID for orderId', async () => {
      const result = await acceptOrder('valid_token', 'not-a-uuid', VALID_RIDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Invalid order or rider ID');
    });

    it('should reject invalid UUID for riderId', async () => {
      const result = await acceptOrder('valid_token', VALID_ORDER_ID, 'bad-id');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Invalid order or rider ID');
    });

    it('should accept order with existing distance_km and compute earning', async () => {
      const mockOrder = { distance_km: 5.2, duration_seconds: 600, lat: 24.79, lng: 85.01, delivery_fee: 63 };
      const mockRider = { phone: '8888888888' };
      const mockUpdatedRows = [{ id: VALID_ORDER_ID }];

      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: null, restaurant_id: TENANT_A }, error: null }) }) }) }) // early rider_id check
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockOrder, error: null }) }) }) }) // order details
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockRider, error: null }) }) }) }) // rider phone
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: null, error: null }) }) }) }) }) }) // active orders check
        .mockReturnValueOnce({ // FCFS update
          update: () => ({
            eq: () => ({
              is: () => ({
                is: () => ({
                                    is: () => ({
in: () => ({
                    eq: () => ({
                      select: () => Promise.resolve({ data: mockUpdatedRows, error: null }),
                    }),
                  }),
                  }),
                }),
              }),
            }),
          }),
        });

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(true);
      expect((result as unknown as AcceptOrderSuccess).distanceKm).toBe(5.2);
      // #148: computes from tenant rider payout config when rider_earning is null, never delivery_fee (ceil(5.2)*12 = 72)
      expect((result as unknown as AcceptOrderSuccess).earning).toBe(72);
    });

    it('#148: preserves frozen rider_earning without overwriting it or reading delivery_fee', async () => {
      const mockOrder = { distance_km: 5.2, duration_seconds: 600, lat: 24.79, lng: 85.01, rider_earning: 54, delivery_fee: 99 };
      const mockRider = { phone: '8888888888', is_online: true };
      let capturedUpdate: Record<string, unknown> | null = null;

      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery)
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: null, rapido_booked_at: null, restaurant_id: TENANT_A }, error: null }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockOrder, error: null }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockRider, error: null }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }) }) }) }) })
        .mockReturnValueOnce({
          update: (payload: Record<string, unknown>) => {
            capturedUpdate = payload;
            return {
              eq: () => ({ is: () => ({ is: () => ({ is: () => ({ in: () => ({ eq: () => ({ select: () => Promise.resolve({ data: [{ id: VALID_ORDER_ID }], error: null }) }) }) }) }) }) }),
            };
          },
        });

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(true);
      expect((result as unknown as AcceptOrderSuccess).earning).toBe(54);
      expect(capturedUpdate).not.toHaveProperty('rider_earning');
    });

    it('#151: threads order.created_at as placedAt on legacy null-earning fallback in acceptOrder', async () => {
      vi.useFakeTimers();
      // Current clock is 22:05 IST (16:35 UTC), OUTSIDE peak window [19:00, 22:00) IST
      vi.setSystemTime(new Date('2026-12-27T16:35:00.000Z'));
      try {
        const { getRiderPayoutConfig } = await import('@/lib/riderPayoutConfig');
        vi.mocked(getRiderPayoutConfig).mockResolvedValueOnce({
          perKmRate: 12,
          returnPayEnabled: false,
          returnPayPerKm: 3,
          peakPayEnabled: true,
          peakPayStart: '19:00',
          peakPayEnd: '22:00',
          peakPayAmount: 25,
        });
        // Order was placed at 21:55 IST (16:25 UTC), INSIDE peak window (and not stale)
        const mockOrder = {
          distance_km: 5.2,
          duration_seconds: 600,
          lat: 24.79,
          lng: 85.01,
          created_at: '2026-12-27T16:25:00.000Z',
          rider_earning: null,
          delivery_fee: 99,
        };
        const mockRider = { phone: '8888888888', is_online: true };

        mocks.mockFrom
          .mockReturnValueOnce(mockRiderQuery)
          .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: null, rapido_booked_at: null, restaurant_id: TENANT_A }, error: null }) }) }) })
          .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockOrder, error: null }) }) }) })
          .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockRider, error: null }) }) }) })
          .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }) }) }) }) })
          .mockReturnValueOnce({
            update: () => ({
              eq: () => ({ is: () => ({ is: () => ({ is: () => ({ in: () => ({ eq: () => ({ select: () => Promise.resolve({ data: [{ id: VALID_ORDER_ID }], error: null }) }) }) }) }) }) }),
            }),
          });

        const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

        expect(result.success).toBe(true);
        // ceil(5.2)*12 = 72 + 25 peak = 97
        expect((result as unknown as AcceptOrderSuccess).earning).toBe(97);
      } finally {
        vi.useRealTimers();
      }
    });

    it('should use estimateRoadRoute when distance_km is missing (zero Google calls)', async () => {
      const mockOrder = { distance_km: null, duration_seconds: null, lat: 24.79, lng: 85.01, prep_deadline: null, created_at: new Date().toISOString(), rider_earning: null, delivery_fee: 24 };
      const mockRider = { phone: '8888888888', is_online: true };
      const mockUpdatedRows = [{ id: VALID_ORDER_ID }];

      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: null, rapido_booked_at: null, restaurant_id: TENANT_A }, error: null }) }) }) }) // early rider_id check
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockOrder, error: null }) }) }) }) // order details
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockRider, error: null }) }) }) }) // rider phone
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }) }) }) }) }) // active orders check
        .mockReturnValueOnce({ // FCFS update
          update: () => ({
            eq: () => ({
              is: () => ({
                is: () => ({
                                    is: () => ({
in: () => ({
                    eq: () => ({
                      select: () => Promise.resolve({ data: mockUpdatedRows, error: null }),
                    }),
                  }),
                  }),
                }),
              }),
            }),
          }),
        });

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(true);
      expect(distanceMocks.getGoogleMapsRouteData).not.toHaveBeenCalled();
      expect(distanceMocks.getGoogleMapsTripRouteData).not.toHaveBeenCalled();
      // estimateRoadRoute from resto (24.79,85.01) to order (24.79,85.01) is ~0 (proximity override not in estimate, but haversine 0)
      const est = estimateRoadRoute({ lat: 24.79, lng: 85.01 }, { lat: 24.79, lng: 85.01 });
      expect((result as unknown as AcceptOrderSuccess).distanceKm).toBeCloseTo(est.distanceKm, 2);
      expect((result as unknown as AcceptOrderSuccess).durationSeconds).toBeCloseTo(est.durationSeconds, 0);
      expect((result as unknown as AcceptOrderSuccess).earning).toBe(20); // 0 km floored to ₹20 via tenant rider config
      // second accept within TTL reuses same estimate without extra Google
      expect(distanceMocks.getGoogleMapsRouteData).not.toHaveBeenCalled();
    });

    it('P18: refuses an accept when distance cannot be derived and no prior earning exists', async () => {
      const mockOrder = { distance_km: null, duration_seconds: null, lat: null, lng: null, rider_earning: null, delivery_fee: null };

      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery)
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: null, rapido_booked_at: null, restaurant_id: TENANT_A }, error: null }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockOrder, error: null }) }) }) });

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/delivery pay unavailable/i);
      expect(mocks.mockFrom).toHaveBeenCalledTimes(3);
    });

    it('P18: preserves a stored earning when the route cannot be derived', async () => {
      const mockOrder = { distance_km: null, duration_seconds: null, lat: null, lng: null, rider_earning: 55, delivery_fee: null };
      let capturedUpdate: Record<string, unknown> | null = null;

      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery)
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: null, rapido_booked_at: null, restaurant_id: TENANT_A }, error: null }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockOrder, error: null }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { phone: '8888888888', is_online: true }, error: null }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }) }) }) }) })
        .mockReturnValueOnce({
          update: (payload: Record<string, unknown>) => {
            capturedUpdate = payload;
            return {
              eq: () => ({ is: () => ({ is: () => ({ is: () => ({ in: () => ({ eq: () => ({ select: () => Promise.resolve({ data: [{ id: VALID_ORDER_ID }], error: null }) }) }) }) }) }) }),
            };
          },
        });

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(true);
      expect((result as unknown as AcceptOrderSuccess).earning).toBe(55);
      expect((capturedUpdate as Record<string, unknown>)).not.toHaveProperty('rider_earning');
      expect((capturedUpdate as Record<string, unknown>)).not.toHaveProperty('distance_km');
    });

    it('BUG: estimate accept publishes INTEGER duration_seconds (DB column is integer)', async () => {
      const mockOrder = { distance_km: null, duration_seconds: null, lat: 24.795, lng: 85.015, prep_deadline: null, created_at: new Date().toISOString(), rider_earning: null, delivery_fee: 24 };
      const mockRider = { phone: '8888888888', is_online: true };
      let updatePayload: Record<string, unknown> | null = null;

      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: null, rapido_booked_at: null, restaurant_id: TENANT_A }, error: null }) }) }) }) // early rider_id check
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockOrder, error: null }) }) }) }) // order details
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockRider, error: null }) }) }) }) // rider phone
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }) }) }) }) }) // active orders check
        .mockReturnValueOnce({ // FCFS update — capture payload
          update: (payload: Record<string, unknown>) => {
            updatePayload = payload;
            return {
              eq: () => ({
                is: () => ({
                  is: () => ({
                                        is: () => ({
in: () => ({
                      eq: () => ({
                        select: () => Promise.resolve({ data: [{ id: VALID_ORDER_ID }], error: null }),
                      }),
                    }),
                    }),
                  }),
                }),
              }),
            };
          },
        });

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(true);
      expect(updatePayload).not.toBeNull();
      expect(Number.isInteger(updatePayload!.duration_seconds)).toBe(true);
    });

    it('should return error when order is already taken (zero rows updated)', async () => {
      const mockOrder = { distance_km: 2, duration_seconds: null, lat: null, lng: null, rider_earning: 40 };
      const mockRider = { phone: '8888888888' };

      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: null, restaurant_id: TENANT_A }, error: null }) }) }) }) // early rider_id check
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockOrder, error: null }) }) }) }) // order details
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockRider, error: null }) }) }) }) // rider phone
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: null, error: null }) }) }) }) }) }) // active orders check
        .mockReturnValueOnce({ // FCFS update returns empty
          update: () => ({
            eq: () => ({
              is: () => ({
                is: () => ({
                                    is: () => ({
in: () => ({
                    eq: () => ({
                      select: () => Promise.resolve({ data: [], error: null }),
                    }),
                  }),
                  }),
                }),
              }),
            }),
          }),
        });

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Order already taken or no longer available');
    });

    it('should reject immediately if order already has a rider_id (early race check)', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: 'some-other-rider', restaurant_id: TENANT_A }, error: null }) }) }) }); // early rider_id check shows taken

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Order already taken or no longer available');
    });

    it('should return error when FCFS update has DB error', async () => {
      const mockOrder = { distance_km: 2, duration_seconds: null, lat: null, lng: null, rider_earning: 40 };
      const mockRider = { phone: '8888888888' };

      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: null, restaurant_id: TENANT_A }, error: null }) }) }) }) // early rider_id check
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockOrder, error: null }) }) }) }) // order details
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockRider, error: null }) }) }) }) // rider phone
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: null, error: null }) }) }) }) }) }) // active orders check
        .mockReturnValueOnce({ // FCFS update with DB error
          update: () => ({
            eq: () => ({
              is: () => ({
                is: () => ({
                                    is: () => ({
in: () => ({
                    eq: () => ({
                      select: () => Promise.resolve({ data: null, error: { message: 'DB failure' } }),
                    }),
                  }),
                  }),
                }),
              }),
            }),
          }),
        });

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('DB failure');
    });

    it('F22: does NOT null-out distance or earning when the order row fetch fails', async () => {
      const mockRider = { phone: '8888888888' };
      const updateMock = vi.fn(() => ({
        eq: () => ({
          is: () => ({
            is: () => ({
                            is: () => ({
in: () => ({
                select: () => Promise.resolve({ data: [{ id: VALID_ORDER_ID }], error: null }),
              }),
              }),
            }),
          }),
        }),
      }));

      mockRiderExists();
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: null, rapido_booked_at: null, restaurant_id: TENANT_A }, error: null }) }) }) }) // early rider_id check
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: { message: 'temporary' } }) }) }) }) // detail fetch fails
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockRider, error: null }) }) }) }) // rider phone (must NOT be reached)
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: null, error: null }) }) }) }) }) }) // active orders check (must NOT be reached)
        .mockReturnValueOnce({ update: updateMock }); // FCFS update (must NOT be reached)

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(updateMock).not.toHaveBeenCalled();
    });

    it('F22: with lat/lng present, uses estimateRoadRoute (zero Google) and publishes computed earning', async () => {
      const mockRider = { phone: '9000000000', is_online: true };
      const updateMock = vi.fn(() => ({
        eq: () => ({
          is: () => ({
            is: () => ({
                            is: () => ({
in: () => ({
                eq: () => ({
                  select: () => Promise.resolve({ data: [{ id: VALID_ORDER_ID }], error: null }),
                }),
              }),
              }),
            }),
          }),
        }),
      }));

      mockRiderExists();
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: null, rapido_booked_at: null, restaurant_id: TENANT_A }, error: null }) }) }) }) // early rider_id check
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { distance_km: null, duration_seconds: null, lat: 24.8, lng: 85.0, prep_deadline: null, created_at: new Date().toISOString(), rider_earning: 60 }, error: null }) }) }) }) // order details: no stored route, prior earning 60 but lat/lng present
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockRider, error: null }) }) }) }) // rider phone
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }) }) }) }) }) // active orders check
        .mockReturnValueOnce({ update: updateMock }); // FCFS update

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(true);
      expect(distanceMocks.getGoogleMapsRouteData).not.toHaveBeenCalled();
      const est = estimateRoadRoute({ lat: 24.79, lng: 85.01 }, { lat: 24.8, lng: 85.0 });
      // Frozen rider_earning is preserved without overwriting it in the update payload.
      expect((result as unknown as AcceptOrderSuccess).earning).toBe(60);
      expect(updateMock).toHaveBeenCalledWith(
        expect.objectContaining({ distance_km: expect.any(Number), duration_seconds: expect.any(Number) }),
      );
      expect(updateMock).toHaveBeenCalledWith(
        expect.not.objectContaining({ rider_earning: expect.anything() }),
      );
      expect(est.distanceKm).toBeGreaterThan(0);
    });

    it('F22: preserves prior rider_earning when distance and coords are absent (no recompute)', async () => {
      const mockRider = { phone: '9000000000', is_online: true };
      const updateMock = vi.fn(() => ({
        eq: () => ({
          is: () => ({
            is: () => ({
                            is: () => ({
in: () => ({
                eq: () => ({
                  select: () => Promise.resolve({ data: [{ id: VALID_ORDER_ID }], error: null }),
                }),
              }),
              }),
            }),
          }),
        }),
      }));

      mockRiderExists();
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: null, rapido_booked_at: null, restaurant_id: TENANT_A }, error: null }) }) }) }) // early rider_id check
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { distance_km: null, duration_seconds: null, lat: null, lng: null, prep_deadline: null, created_at: new Date().toISOString(), rider_earning: 60 }, error: null }) }) }) }) // order details: no coords, no distance, prior earning 60
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockRider, error: null }) }) }) }) // rider phone
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }) }) }) }) }) // active orders check
        .mockReturnValueOnce({ update: updateMock }); // FCFS update

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(true);
      expect((result as unknown as AcceptOrderSuccess).earning).toBe(60);
      expect(updateMock).toHaveBeenCalledWith(
        expect.not.objectContaining({ rider_earning: expect.anything() }),
      );
      expect(updateMock).toHaveBeenCalledWith(
        expect.not.objectContaining({ distance_km: expect.anything() }),
      );
    });

    it('should reject via FCFS guard when early check passes but order taken before update', async () => {
      const mockOrder = { distance_km: 2, duration_seconds: null, lat: null, lng: null, rider_earning: 40 };
      const mockRider = { phone: '8888888888' };

      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: null, restaurant_id: TENANT_A }, error: null }) }) }) }) // early check: rider_id is null
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockOrder, error: null }) }) }) }) // order details
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockRider, error: null }) }) }) }) // rider phone
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: null, error: null }) }) }) }) }) }) // active orders check
        .mockReturnValueOnce({ // FCFS update: returns empty (another rider claimed it first)
          update: () => ({
            eq: () => ({
              is: () => ({
                is: () => ({
                                    is: () => ({
in: () => ({
                    eq: () => ({
                      select: () => Promise.resolve({ data: [], error: null }),
                    }),
                  }),
                  }),
                }),
              }),
            }),
          }),
        });

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Order already taken or no longer available');
    });

    // Phase 0: solo-only FCFS — acceptOrder must never create a batch.
    it('should never write batch_id on accept (solo-only FCFS)', async () => {
      const mockOrder = { distance_km: 2.5, duration_seconds: 600, lat: null, lng: null, delivery_fee: 36 };
      const mockRider = { phone: '8888888888' };
      const mockUpdatedRows = [{ id: VALID_ORDER_ID }];
      let capturedUpdate: Record<string, unknown> | null = null;

      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: null, restaurant_id: TENANT_A }, error: null }) }) }) }) // early rider_id check
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockOrder, error: null }) }) }) }) // order details
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockRider, error: null }) }) }) }) // rider phone
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }) }) }) }) }) // active orders: none
        .mockReturnValueOnce({ // FCFS update — capture payload
          update: (payload: Record<string, unknown>) => {
            capturedUpdate = payload;
            return {
              eq: () => ({
                is: () => ({
                  is: () => ({
                                        is: () => ({
in: () => ({
                      eq: () => ({
                        select: () => Promise.resolve({ data: mockUpdatedRows, error: null }),
                      }),
                    }),
                    }),
                  }),
                }),
              }),
            };
          },
        });

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(true);
      expect(capturedUpdate).not.toBeNull();
      expect(capturedUpdate as Record<string, unknown>).not.toHaveProperty('batch_id');
    });

    it('S2-03: refuses a second solo accept when the rider already holds an active order', async () => {
      const mockOrder = { distance_km: 2.5, duration_seconds: 600, lat: 24.795, lng: 85.015, delivery_fee: 40 };
      const mockRider = { phone: '8888888888', is_online: true };

      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists + active membership
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: null, restaurant_id: TENANT_A }, error: null }) }) }) }) // early tenant/race check
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockOrder, error: null }) }) }) }) // order details
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockRider, error: null }) }) }) }) // rider phone
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: [{ id: 'other-order-id' }], error: null }) }) }) }) }) }); // one active order

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/already have an active order/i);
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });

    it('S2-03: refuses an accept when the rider has no active membership', async () => {
      mocks.mockFrom.mockReturnValueOnce({
        select: () => ({
          eq: () => ({
            eq: () => ({
              single: () => Promise.resolve({ data: { id: VALID_RIDER_ID, rider_memberships: [] }, error: null }),
            }),
          }),
        }),
      });

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/not an active rider/i);
      expect(mocks.mockFrom).toHaveBeenCalledTimes(1);
    });

    it('S2-03: a cross-tenant order id is "not found" for accept', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery)
        .mockReturnValueOnce({
          select: () => ({
            eq: () => ({
              single: () => Promise.resolve({ data: { rider_id: null, rapido_booked_at: null, restaurant_id: TENANT_B }, error: null }),
            }),
          }),
        });

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Order not found');
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });

    it('Gap3: 0 active orders → accepts any valid unassigned order (no distance gate)', async () => {
      const mockOrder = { distance_km: 5.0, duration_seconds: 600, lat: 24.79, lng: 85.06, delivery_fee: 60 };
      const mockRider = { phone: '8888888888', is_online: true };
      const mockUpdatedRows = [{ id: VALID_ORDER_ID }];

      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery)
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: null, restaurant_id: TENANT_A }, error: null }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockOrder, error: null }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockRider, error: null }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }) }) }) }) })
        .mockReturnValueOnce({
          update: () => ({
            eq: () => ({
              is: () => ({
                is: () => ({
                                    is: () => ({
in: () => ({
                    eq: () => ({
                      select: () => Promise.resolve({ data: mockUpdatedRows, error: null }),
                    }),
                  }),
                  }),
                }),
              }),
            }),
          }),
        });

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(true);
      expect(distanceMocks.getGoogleMapsTripRouteData).not.toHaveBeenCalled();
    });

    it('S2-03: any active order blocks a second solo accept, regardless of status', async () => {
      const mockOrder = { distance_km: 5.0, duration_seconds: 600, lat: 24.793, lng: 85.02, delivery_fee: 60 };
      const mockRider = { phone: '8888888888', is_online: true };

      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery)
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: null, restaurant_id: TENANT_A }, error: null }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockOrder, error: null }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockRider, error: null }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: [{ id: 'active-1' }], error: null }) }) }) }) }) });

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/already have an active order/i);
      expect(distanceMocks.getGoogleMapsTripRouteData).not.toHaveBeenCalled();
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });

    it('GAP-7 [C7.2]: should reject accept when order is stale past prep_deadline + grace with no DB write', async () => {
      const now = Date.now();
      const mockOrder = {
        distance_km: 2.5,
        duration_seconds: 600,
        lat: 24.79,
        lng: 85.05,
        prep_deadline: new Date(now - 30 * 60 * 1000).toISOString(),
      };

      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: null, restaurant_id: TENANT_A }, error: null }) }) }) }) // early rider_id check
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockOrder, error: null }) }) }) }); // order details returns stale order

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/stale/i);
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });

    it('GAP-7 [C7.3]: should reject accept when rider is_online is false with clear error and no DB write', async () => {
      const mockOrder = { distance_km: 2.5, duration_seconds: 600, lat: 24.79, lng: 85.05, delivery_fee: 36 };
      const mockRider = { phone: '8888888888', is_online: false };

      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: null, restaurant_id: TENANT_A }, error: null }) }) }) }) // early rider_id check
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockOrder, error: null }) }) }) }) // order details
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockRider, error: null }) }) }) }); // rider details: is_online = false

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/offline/i);
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });

    it('should reject accept when order is booked for Rapido', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery)
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: null, rapido_booked_at: '2026-09-21T18:00:00Z', restaurant_id: TENANT_A }, error: null }) }) }) });

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/already taken or no longer available/i);
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });

    it('acceptOrder final update atomically refuses Rapido-booked orders', async () => {
      const mockOrder = { distance_km: 5.2, duration_seconds: 600, lat: 24.79, lng: 85.01, delivery_fee: 63 };
      const mockRider = { phone: '8888888888', is_online: true };
      const mockUpdatedRows = [{ id: VALID_ORDER_ID }];
      const selectMock = vi.fn().mockResolvedValue({ data: mockUpdatedRows, error: null });
      const restaurantEq = vi.fn().mockReturnValue({ select: selectMock });
      const inMock = vi.fn().mockReturnValue({ eq: restaurantEq });
      const issueIs = vi.fn().mockReturnValue({ in: inMock });
      const rapidoIs = vi.fn().mockReturnValue({ is: issueIs });
      const riderIs = vi.fn().mockReturnValue({ is: rapidoIs });

      const finalUpdateChain = {
        update: () => ({
          eq: () => ({
            is: riderIs,
          }),
        }),
      };

      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: null, rapido_booked_at: null, restaurant_id: TENANT_A }, error: null }) }) }) }) // early check
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockOrder, error: null }) }) }) }) // order details
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockRider, error: null }) }) }) }) // rider phone
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }) }) }) }) }) // active orders
        .mockReturnValueOnce(finalUpdateChain as unknown as ReturnType<typeof mocks.mockFrom>);

      await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(rapidoIs).toHaveBeenCalledWith('rapido_booked_at', null);
      expect(issueIs).toHaveBeenCalledWith('pickup_issue_at', null);
      // S2-03: the conditional write itself asserts the membership tenant.
      expect(restaurantEq).toHaveBeenCalledWith('restaurant_id', TENANT_A);
    });

    it('refuses an order awaiting restaurant readiness after a pickup issue', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce({
          select: () => ({
            eq: () => ({
              single: () => Promise.resolve({
                data: {
                  rider_id: null,
                  rapido_booked_at: null,
                  restaurant_id: TENANT_A,
                  pickup_issue_at: '2027-01-01T10:00:00.000Z',
                },
                error: null,
              }),
            }),
          }),
        });

      const result = await acceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Order has a pickup issue and is awaiting restaurant readiness confirmation');
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });
  });

  // ─── startRiding ──────────────────────────────────────────────────
  describe('startRiding', () => {
    it('should reject when rider session is invalid', async () => {
      mocks.mockVerifyRiderToken.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

      const result = await startRiding('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
    });

    it('should reject when rider session ID does not match riderId param', async () => {
      mocks.mockVerifyRiderToken.mockResolvedValueOnce({
        success: true,
        session: { id: 'different-rider-id', name: 'Other', phone: '1111111111' },
      });

      const result = await startRiding('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized: rider session does not match');
    });

    it('should reject invalid UUID', async () => {
      const result = await startRiding('valid_token', 'bad-id', VALID_RIDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Invalid order or rider ID');
    });

    it('should return error when order belongs to a different rider', async () => {
      mockRiderExists();
      mocks.mockFrom.mockReturnValueOnce({
        select: () => ({
          eq: () => ({
            single: () => Promise.resolve({
              data: { rider_id: 'other-rider-id', order_status: 'ready' },
              error: null,
            }),
          }),
        }),
      });

      const result = await startRiding('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Not your order');
    });

    it('should succeed when order is already out_for_delivery', async () => {
      mockRiderExists();
      mocks.mockFrom.mockReturnValueOnce({
        select: () => ({
          eq: () => ({
            single: () => Promise.resolve({
              data: { rider_id: VALID_RIDER_ID, order_status: 'out_for_delivery' },
              error: null,
            }),
          }),
        }),
      });

      const result = await startRiding('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(true);
    });

    it('VC-5.2: refuses ready -> out_for_delivery without a verified pickup code', async () => {
      mockRiderExists();
      mocks.mockFrom.mockReturnValueOnce({
        select: () => ({
          eq: () => ({
            single: () => Promise.resolve({
              data: { rider_id: VALID_RIDER_ID, order_status: 'ready', manual_dispatch: true },
              error: null,
            }),
          }),
        }),
      });

      const result = await startRiding('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/pickup code/i);
      // Must never write out_for_delivery without proof: only riders + orders reads happen.
      expect(mocks.mockFrom.mock.calls.map((c) => c[0])).toEqual(['riders', 'orders']);
      expect(revalidateMocks.revalidatePath).not.toHaveBeenCalled();
    });

    it('VC-5.2: refuses preparing -> out_for_delivery without a verified pickup code', async () => {
      mockRiderExists();
      mocks.mockFrom.mockReturnValueOnce({
        select: () => ({
          eq: () => ({
            single: () => Promise.resolve({
              data: { rider_id: VALID_RIDER_ID, order_status: 'preparing', manual_dispatch: true },
              error: null,
            }),
          }),
        }),
      });

      const result = await startRiding('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/pickup code/i);
      expect(mocks.mockFrom.mock.calls.map((c) => c[0])).toEqual(['riders', 'orders']);
    });
  });

  // ─── markOrderAsDeliveredRider ─────────────────────────────────────
  describe('markOrderAsDeliveredRider', () => {
    // S2-05 delivery reads chain two restaurant-scoped filters before .single;
    // this chain tolerates any number of .eq() calls.
    function orderFetch(data: unknown, error: unknown = null) {
      const node: Record<string, unknown> = {
        single: () => Promise.resolve({ data, error }),
      };
      node.eq = () => node;
      return { select: () => node };
    }

    it('should reject when rider session is invalid', async () => {
      mocks.mockVerifyRiderToken.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

      const result = await markOrderAsDeliveredRider('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
    });

    it('should reject when rider session ID does not match riderId param', async () => {
      mocks.mockVerifyRiderToken.mockResolvedValueOnce({
        success: true,
        session: { id: 'different-rider-id', name: 'Other', phone: '1111111111' },
      });

      const result = await markOrderAsDeliveredRider('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized: rider session does not match');
    });

    it('should reject invalid UUID', async () => {
      const result = await markOrderAsDeliveredRider('valid_token', 'bad-id', VALID_RIDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Invalid order or rider ID');
    });

    it('should return error when order belongs to a different rider', async () => {
      mockRiderExists();
      mocks.mockFrom.mockReturnValueOnce(orderFetch({
        rider_id: 'other-rider',
        order_status: 'out_for_delivery',
        rider_earning: 500,
        restaurant_id: TENANT_A,
      }));

      const result = await markOrderAsDeliveredRider('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Not your order');
    });

    it('refuses a cross-tenant order before any delivery RPC', async () => {
      mockRiderExists();
      mocks.mockFrom.mockReturnValueOnce(orderFetch({
        rider_id: VALID_RIDER_ID,
        order_status: 'out_for_delivery',
        rider_earning: 500,
        delivery_fee: 500,
        restaurant_id: TENANT_B,
      }));

      const result = await markOrderAsDeliveredRider('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Order not found');
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('refuses delivery when the rider has no active membership', async () => {
      mocks.mockFrom.mockReturnValueOnce({
        select: () => ({
          eq: () => ({
            eq: () => ({
              single: () => Promise.resolve({
                data: { id: VALID_RIDER_ID, rider_memberships: [] },
                error: null,
              }),
            }),
          }),
        }),
      });

      const result = await markOrderAsDeliveredRider('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('You are not an active rider at this restaurant.');
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('should return error when order status is not out_for_delivery', async () => {
      mockRiderExists();
      mocks.mockFrom.mockReturnValueOnce(orderFetch({
        rider_id: VALID_RIDER_ID,
        order_status: 'ready',
        rider_earning: 500,
        restaurant_id: TENANT_A,
      }));

      const result = await markOrderAsDeliveredRider('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Order must be out for delivery');
    });

    it('should call deliver_order RPC on valid request', async () => {
      mockRiderExists();
      mocks.mockFrom.mockReturnValueOnce(orderFetch({
        rider_id: VALID_RIDER_ID,
        order_status: 'out_for_delivery',
        rider_earning: 650,
        delivery_fee: 650,
        restaurant_id: TENANT_A,
        lat: 24.79,
        lng: 85.01,
        pickup_otp_verified_at: '2026-10-19T10:00:00.000Z',
      }));
      mocks.mockFrom.mockReturnValueOnce(mockRiderLocationQuery);

      mocks.mockRpc.mockResolvedValueOnce({ error: null });

      const result = await markOrderAsDeliveredRider('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(true);
      expect(mocks.mockRpc).toHaveBeenCalledWith('deliver_order', {
        p_restaurant_id: TENANT_A,
        p_order_id: VALID_ORDER_ID,
        p_rider_id: VALID_RIDER_ID,
      });
    });

    it('accepts the stored delivery fee as the pay source when rider_earning is not set', async () => {
      mockRiderExists();
      mocks.mockFrom.mockReturnValueOnce(orderFetch({
        rider_id: VALID_RIDER_ID,
        order_status: 'out_for_delivery',
        rider_earning: 0,
        delivery_fee: 72,
        restaurant_id: TENANT_A,
        distance_km: 5.0,
        lat: 24.79,
        lng: 85.01,
        pickup_otp_verified_at: '2026-10-19T10:00:00.000Z',
      }));
      mocks.mockFrom.mockReturnValueOnce(mockRiderLocationQuery);

      mocks.mockRpc.mockResolvedValueOnce({ error: null });

      await markOrderAsDeliveredRider('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      // The RPC derives the earning from the order's delivery fee; the action
      // never sends a caller-chosen payout.
      expect(mocks.mockRpc).toHaveBeenCalledWith('deliver_order', {
        p_restaurant_id: TENANT_A,
        p_order_id: VALID_ORDER_ID,
        p_rider_id: VALID_RIDER_ID,
      });
    });

    it('should return error on RPC failure', async () => {
      mockRiderExists();
      mocks.mockFrom.mockReturnValueOnce(orderFetch({
        rider_id: VALID_RIDER_ID,
        order_status: 'out_for_delivery',
        rider_earning: 600,
        delivery_fee: 600,
        restaurant_id: TENANT_A,
        lat: 24.79,
        lng: 85.01,
        pickup_otp_verified_at: '2026-10-19T10:00:00.000Z',
      }));
      mocks.mockFrom.mockReturnValueOnce(mockRiderLocationQuery);

      mocks.mockRpc.mockResolvedValueOnce({ error: { message: 'RPC failed' } });

      const result = await markOrderAsDeliveredRider('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('RPC failed');
    });

    it('refuses a stale stored fix even when it is at the drop pin', async () => {
      mockRiderExists();
      mocks.mockFrom.mockReturnValueOnce(orderFetch({
        rider_id: VALID_RIDER_ID,
        order_status: 'out_for_delivery',
        rider_earning: 650,
        delivery_fee: 650,
        restaurant_id: TENANT_A,
        lat: 24.79,
        lng: 85.01,
        pickup_otp_verified_at: '2026-10-19T10:00:00.000Z',
      }));
      mocks.mockFrom.mockReturnValueOnce(mockStaleRiderLocationQuery);

      const result = await markOrderAsDeliveredRider('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Delivery proof missing: rider location unavailable');
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('refuses a stored fix with no freshness timestamp', async () => {
      mockRiderExists();
      mocks.mockFrom.mockReturnValueOnce(orderFetch({
        rider_id: VALID_RIDER_ID,
        order_status: 'out_for_delivery',
        rider_earning: 650,
        delivery_fee: 650,
        restaurant_id: TENANT_A,
        lat: 24.79,
        lng: 85.01,
        pickup_otp_verified_at: '2026-10-19T10:00:00.000Z',
      }));
      mocks.mockFrom.mockReturnValueOnce(orderFetch({
        current_location: { lat: 24.79, lng: 85.01 },
      }));

      const result = await markOrderAsDeliveredRider('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Delivery proof missing: rider location unavailable');
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('rejects delivering batch stop 2 before stop 1 is delivered (F11)', async () => {
      const orderId2 = '22222222-2222-3333-4444-555555555555';
      const batchId = 'b1-aaaa-bbbb-cccc-dddddddddddd';
      mockRiderExists();
      // order is stop 2
      mocks.mockFrom.mockReturnValueOnce(orderFetch({
        rider_id: VALID_RIDER_ID,
        order_status: 'out_for_delivery',
        rider_earning: 60,
        delivery_fee: 60,
        restaurant_id: TENANT_A,
        batch_id: batchId,
        batch_index: 2,
        lat: 24.79,
        lng: 85.01,
        pickup_otp_verified_at: '2026-10-19T10:00:00.000Z',
      }));
      mocks.mockFrom.mockReturnValueOnce(mockRiderLocationQuery);
      // first stop not delivered
      mocks.mockFrom.mockReturnValueOnce(orderFetch({ order_status: 'out_for_delivery' }));
      mocks.mockRpc.mockResolvedValueOnce({ error: null });

      const result = await markOrderAsDeliveredRider('valid_token', orderId2, VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Batch: deliver stop 1 first');
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });

    it('allows stop 2 when stop 1 is delivered', async () => {
      const orderId2 = '22222222-2222-3333-4444-555555555555';
      const batchId = 'b1-aaaa-bbbb-cccc-dddddddddddd';
      mockRiderExists();
      mocks.mockFrom.mockReturnValueOnce(orderFetch({
        rider_id: VALID_RIDER_ID,
        order_status: 'out_for_delivery',
        rider_earning: 60,
        delivery_fee: 60,
        restaurant_id: TENANT_A,
        batch_id: batchId,
        batch_index: 2,
        lat: 24.79,
        lng: 85.01,
        pickup_otp_verified_at: '2026-10-19T10:00:00.000Z',
      }));
      mocks.mockFrom.mockReturnValueOnce(mockRiderLocationQuery);
      mocks.mockFrom.mockReturnValueOnce(orderFetch({ order_status: 'delivered' }));
      mocks.mockRpc.mockResolvedValueOnce({ error: null });

      const result = await markOrderAsDeliveredRider('valid_token', orderId2, VALID_RIDER_ID);

      expect(result.success).toBe(true);
      expect(mocks.mockRpc).toHaveBeenCalledWith('deliver_order', {
        p_restaurant_id: TENANT_A,
        p_order_id: orderId2,
        p_rider_id: VALID_RIDER_ID,
      });
    });
  });

  // ─── updateLocation ──────────────────────────────────────────────
  describe('updateLocation', () => {
    it('should reject invalid UUID', async () => {
      const result = await updateLocation('valid_token', 'bad-id', 28.61, 77.20);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Invalid rider ID');
    });

    it('should reject when rider session is invalid', async () => {
      mocks.mockVerifyRiderToken.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

      const result = await updateLocation('valid_token', VALID_RIDER_ID, 28.61, 77.20);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
    });

    it('should reject when rider session ID does not match riderId', async () => {
      mocks.mockVerifyRiderToken.mockResolvedValueOnce({
        success: true,
        session: { id: 'different-rider-id', name: 'Other', phone: '1111111111' },
      });

      const result = await updateLocation('valid_token', VALID_RIDER_ID, 28.61, 77.20);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized: rider session does not match');
    });

    it('should write through the shared recordRiderLocation writer with the active tenant', async () => {
      mocks.mockSingle.mockResolvedValueOnce({
        data: {
          id: VALID_RIDER_ID,
          rider_memberships: [{ id: 'membership-a', restaurant_id: TENANT_A, status: 'active' }],
        },
        error: null,
      });
      writeMocks.recordRiderLocation.mockResolvedValueOnce({ success: true });

      const result = await updateLocation('valid_token', VALID_RIDER_ID, 28.6139, 77.209);

      expect(result.success).toBe(true);
      expect(writeMocks.recordRiderLocation).toHaveBeenCalledWith(
        VALID_RIDER_ID,
        28.6139,
        77.209,
        TENANT_A,
      );
    });

    it('refuses to write without an active membership', async () => {
      const result = await updateLocation('valid_token', VALID_RIDER_ID, 28.6139, 77.209);

      expect(result).toEqual({ success: false, error: 'No active restaurant membership' });
      expect(writeMocks.recordRiderLocation).not.toHaveBeenCalled();
    });

    it('should surface the shared writer error when the write fails', async () => {
      mocks.mockSingle.mockResolvedValueOnce({
        data: {
          id: VALID_RIDER_ID,
          rider_memberships: [{ id: 'membership-a', restaurant_id: TENANT_A, status: 'active' }],
        },
        error: null,
      });
      writeMocks.recordRiderLocation.mockResolvedValueOnce({ success: false, error: 'DB down' });

      const result = await updateLocation('valid_token', VALID_RIDER_ID, 28.6139, 77.209);

      expect(result).toEqual({ success: false, error: 'DB down' });
    });
  });

  // ─── setRiderOnline ──────────────────────────────────────────────
  describe('setRiderOnline', () => {
    it('should reject invalid UUID', async () => {
      const result = await setRiderOnline('valid_token', 'bad-id', true);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Invalid rider ID');
    });

    it('should reject when rider session is invalid', async () => {
      mocks.mockVerifyRiderToken.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

      const result = await setRiderOnline('valid_token', VALID_RIDER_ID, true);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
    });

    it('should reject when rider session ID does not match riderId', async () => {
      mocks.mockVerifyRiderToken.mockResolvedValueOnce({
        success: true,
        session: { id: 'different-rider-id', name: 'Other', phone: '1111111111' },
      });

      const result = await setRiderOnline('valid_token', VALID_RIDER_ID, true);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized: rider session does not match');
    });

    it('should update is_online to true with valid session', async () => {
      mockRiderExists();
      mocks.mockFrom.mockReturnValueOnce({
        update: () => ({
          eq: () => Promise.resolve({ error: null }),
        }),
      });

      const result = await setRiderOnline('valid_token', VALID_RIDER_ID, true);

      expect(result.success).toBe(true);
      expect(mocks.mockFrom).toHaveBeenCalledWith('riders');
    });

    it('should update is_online to false with valid session', async () => {
      mockRiderExists();
      mocks.mockFrom.mockReturnValueOnce({
        update: () => ({
          eq: () => Promise.resolve({ error: null }),
        }),
      });

      const result = await setRiderOnline('valid_token', VALID_RIDER_ID, false);

      expect(result.success).toBe(true);
    });

    it('should return error on DB failure', async () => {
      mockRiderExists();
      mocks.mockFrom.mockReturnValueOnce({
        update: () => ({
          eq: () => Promise.resolve({ error: { message: 'Update failed' } }),
        }),
      });

      const result = await setRiderOnline('valid_token', VALID_RIDER_ID, true);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Update failed');
    });
  });

  // ─── getRiderStats ────────────────────────────────────────────────
  describe('getRiderStats', () => {
    it('should return zero stats for invalid UUID', async () => {
      const result = await getRiderStats('bad-id');

      expect(result.totalDeliveries).toBe(0);
      expect(result.totalEarnings).toBe(0);
      expect(result.todayDeliveries).toBe(0);
      expect(result.todayEarnings).toBe(0);
      expect(result.todayDistanceKm).toBe(0);
    });

    it('returns totals plus today and week aggregates from one order read', async () => {
      mockRiderExists();
      mocks.mockSingle.mockResolvedValueOnce({
        data: { total_deliveries: 42, total_earnings: 25000 },
        error: null,
      });
      const todayIso = new Date().toISOString();
      mocks.mockGte.mockResolvedValueOnce({
        data: [
          { rider_earning: 550, distance_km: 5.0, delivered_at: todayIso },
          { rider_earning: 600, distance_km: 10.0, delivered_at: '2020-01-01T00:00:00.000Z' },
        ],
        error: null,
      });

      const result = await getRiderStats(VALID_RIDER_ID, 'valid_token');

      expect(result.totalDeliveries).toBe(42);
      expect(result.totalEarnings).toBe(25000);
      expect(result.todayDeliveries).toBe(1);
      expect(result.todayEarnings).toBe(550);
      expect(result.todayDistanceKm).toBe(5);
      expect(result.weekDeliveries).toBe(2);
      expect(result.weekEarnings).toBe(1150);
    });

    it('uses the payout fallback for a delivered week row with null rider_earning', async () => {
      mockRiderExists();
      mocks.mockSingle.mockResolvedValueOnce({
        data: { total_deliveries: 2, total_earnings: 81 },
        error: null,
      });
      const todayIso = new Date().toISOString();
      mocks.mockGte.mockResolvedValueOnce({
        data: [
          { rider_earning: null, distance_km: 3.0, delivered_at: todayIso },
          { rider_earning: 41, distance_km: 2.0, delivered_at: todayIso },
        ],
        error: null,
      });

      const result = await getRiderStats(VALID_RIDER_ID, 'valid_token');

      expect(result.weekDeliveries).toBe(2);
      expect(result.weekEarnings).toBe(77); // 3.0 km * 12 + 41
      expect(result.todayDeliveries).toBe(2);
      expect(result.todayEarnings).toBe(77);
      expect(result.todayDistanceKm).toBe(5);
    });

    it('excludes soft-deleted delivered orders from the week read', async () => {
      mockRiderExists();
      mocks.mockSingle.mockResolvedValueOnce({
        data: { total_deliveries: 1, total_earnings: 41 },
        error: null,
      });
      mocks.mockGte.mockResolvedValueOnce({ data: [], error: null });

      await getRiderStats(VALID_RIDER_ID, 'valid_token');

      expect(mocks.mockIs).toHaveBeenCalledWith('deleted_at', null);
    });

    it('should handle null rider data gracefully', async () => {
      mockRiderExists();
      mocks.mockSingle.mockResolvedValueOnce({ data: null, error: null });
      mocks.mockGte.mockResolvedValueOnce({ data: [], error: null });

      const result = await getRiderStats(VALID_RIDER_ID, 'valid_token');

      expect(result.totalDeliveries).toBe(0);
      expect(result.totalEarnings).toBe(0);
      expect(result.todayDeliveries).toBe(0);
      expect(result.todayEarnings).toBe(0);
      expect(result.weekDeliveries).toBe(0);
      expect(result.weekEarnings).toBe(0);
    });

    it('sums stored rider_earning with no bonus and no breakdown columns', async () => {
      mockRiderExists();
      mocks.mockSingle.mockResolvedValueOnce({
        data: { total_deliveries: 2, total_earnings: 94 },
        error: null,
      });
      const todayIso = new Date().toISOString();
      mocks.mockGte.mockResolvedValueOnce({
        data: [
          { rider_earning: 53, distance_km: 3.5, batch_id: 'batch-xyz', delivered_at: todayIso },
          { rider_earning: 41, distance_km: 2.0, batch_id: 'batch-xyz', delivered_at: todayIso },
        ],
        error: null,
      });

      const result = await getRiderStats(VALID_RIDER_ID, 'valid_token');

      expect(result.todayEarnings).toBe(94);
      expect(result.todayDeliveries).toBe(2);
      expect(result.weekEarnings).toBe(94);
      expect(result.weekDeliveries).toBe(2);
      expect(result).not.toHaveProperty('todayNightlyBonus');
      expect(result).not.toHaveProperty('todayDeliveryFees');
      expect(result).not.toHaveProperty('todayPickupPay');
    });

    it('includes paid cancelled-after-pickup legs in earnings without counting them as deliveries', async () => {
      mockRiderExists();
      mocks.mockSingle.mockResolvedValueOnce({
        data: { total_deliveries: 10, total_earnings: 500 },
        error: null,
      });
      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date('2026-12-16T14:00:00+05:30'));
        mocks.mockGte
          .mockResolvedValueOnce({
            data: [
              { rider_earning: 60, distance_km: 4.5, delivered_at: '2026-12-16T10:00:00+05:30' },
              { rider_earning: 40, distance_km: 2.0, delivered_at: '2026-12-15T18:00:00+05:30' },
            ],
            error: null,
          })
          .mockResolvedValueOnce({
            data: [
              { rider_earning: 48, cancellation_stage: 3, utf_at: null, updated_at: '2026-12-16T11:00:00+05:30' },
              {
                rider_earning: 35,
                cancellation_stage: 2,
                utf_at: '2026-12-16T10:30:00+05:30',
                updated_at: '2026-12-15T19:00:00+05:30',
              },
              { rider_earning: 50, cancellation_stage: 2, utf_at: null, updated_at: '2026-12-16T09:00:00+05:30' },
              { rider_earning: 0, cancellation_stage: 3, utf_at: null, updated_at: '2026-12-16T09:30:00+05:30' },
            ],
            error: null,
          });

        const result = await getRiderStats(VALID_RIDER_ID, 'valid_token');

        expect(result.todayDeliveries).toBe(1);
        expect(result.weekDeliveries).toBe(2);
        expect(result.todayEarnings).toBe(108);
        expect(result.weekEarnings).toBe(60 + 40 + 48 + 35);
        expect(result.todayDistanceKm).toBe(4.5);
        expect(mocks.mockNot).toHaveBeenCalledWith('cancellation_stage', 'is', null);
        expect(mocks.mockSelect).toHaveBeenCalledWith(
          'rider_earning, updated_at, cancellation_stage, utf_at',
        );
        const tenantFilters = mocks.mockEq.mock.calls.filter(
          ([col, val]) => col === 'restaurant_id' && val === TENANT_A,
        );
        expect(tenantFilters).toHaveLength(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('returns zero stats when the cancelled orders read rejects', async () => {
      mockRiderExists();
      mocks.mockSingle.mockResolvedValueOnce({
        data: { total_deliveries: 1, total_earnings: 40 },
        error: null,
      });
      mocks.mockGte
        .mockResolvedValueOnce({
          data: [{ rider_earning: 550, distance_km: 5, delivered_at: new Date().toISOString() }],
          error: null,
        })
        .mockRejectedValueOnce(new Error('network down'));

      const result = await getRiderStats(VALID_RIDER_ID, 'valid_token');

      expect(result.totalDeliveries).toBe(0);
      expect(result.todayDeliveries).toBe(0);
      expect(result.weekEarnings).toBe(0);
    });

    it('returns zero stats when the week read rejects', async () => {
      mockRiderExists();
      mocks.mockSingle.mockResolvedValueOnce({
        data: { total_deliveries: 1, total_earnings: 40 },
        error: null,
      });
      mocks.mockGte.mockRejectedValueOnce(new Error('network down'));

      const result = await getRiderStats(VALID_RIDER_ID, 'valid_token');

      expect(result.totalDeliveries).toBe(0);
      expect(result.todayDeliveries).toBe(0);
      expect(result.weekEarnings).toBe(0);
    });
  });

  // ─── getRiderActiveOrders ────────────────────────────────────────
  describe('getRiderActiveOrders', () => {
    it('returns empty data when the orders read rejects', async () => {
      mockRiderExists();
      mocks.mockLimit.mockRejectedValueOnce(new Error('network down'));

      const result = await getRiderActiveOrders(VALID_RIDER_ID, 'valid_token');

      expect(result).toEqual({ data: [] });
    });
  });

  // ─── getRiderPendingReturns ──────────────────────────────────────
  describe('getRiderPendingReturns', () => {
    it('returns an empty list when the returns read rejects', async () => {
      mocks.mockEq
        .mockReturnValueOnce(mocks.mockEq())
        .mockRejectedValueOnce(new Error('network down'));

      const result = await getRiderPendingReturns('valid_token');

      expect(result).toEqual([]);
    });
  });

  // ─── getRiderEarningHistory ─────────────────────────────────────
  describe('getRiderEarningHistory', () => {
    const emptyBucket = {
      deliveredEarnings: 0,
      cancelledEarnings: 0,
      otherEarnings: 0,
      penaltyTotal: 0,
      netTotal: 0,
      deliveries: 0,
    };

    const historyChain = ({ data, error = null }: { data: unknown; error?: unknown }) => ({
      select: () => ({
        eq: () => ({
          is: () => ({
            eq: () => ({
              eq: () => ({
                gte: () => ({
                  order: () => Promise.resolve({ data, error }),
                }),
              }),
            }),
          }),
        }),
      }),
    });

    const returnsChain = ({ data, error = null }: { data: unknown; error?: unknown }) => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            in: () => ({
              gte: () => ({
                order: () => Promise.resolve({ data, error }),
              }),
            }),
          }),
        }),
      }),
    });

    const cancelledChain = ({ data, error = null }: { data: unknown; error?: unknown }) => ({
      select: () => ({
        eq: () => ({
          is: () => ({
            eq: () => ({
              eq: () => ({
                not: () => ({
                  gte: () => ({
                    lte: () => Promise.resolve({ data, error }),
                  }),
                }),
              }),
            }),
          }),
        }),
      }),
    });

    const settlementChain = ({ data, error = null }: { data: unknown; error?: unknown }) => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: () => Promise.resolve({ data, error }),
            }),
          }),
        }),
      }),
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('returns seven IST week buckets and 4-6 clipped month weeks', async () => {
      vi.setSystemTime(new Date('2026-11-09T12:00:00+05:30'));
      mockRiderExists();
      mocks.mockFrom
        .mockReturnValueOnce(historyChain({
          data: [{
            id: 'd-1',
            friendly_id: 'D1',
            rider_earning: 100,
            distance_km: 2,
            delivered_at: '2026-11-09T04:00:00.000Z',
          }],
        }))
        .mockReturnValueOnce(returnsChain({
          data: [{
            id: 'r-1',
            order_id: VALID_ORDER_ID,
            status: 'returned',
            return_leg_earning: 20,
            penalty_amount: 30,
            penalty_reason: 'Late',
            confirmed_at: '2026-11-09T05:00:00.000Z',
            orders: { friendly_id: 'R1' },
          }],
        }))
        .mockReturnValueOnce(cancelledChain({
          data: [{
            id: 'c-1',
            rider_earning: 50,
            cancellation_stage: 3,
            utf_at: null,
            updated_at: '2026-11-09T04:30:00.000Z',
          }],
        }))
        .mockReturnValueOnce(settlementChain({ data: null }));

      const result = await getRiderEarningHistory(VALID_RIDER_ID, 'valid_token');
      expect(result.success).toBe(true);
      const data = result.data!;

      expect(data.weekDays).toHaveLength(7);
      expect(data.weekDays.map((day) => day.date)).toEqual([
        '2026-11-09',
        '2026-11-10',
        '2026-11-11',
        '2026-11-12',
        '2026-11-13',
        '2026-11-14',
        '2026-11-15',
      ]);
      expect(data.weekDays[0]).toEqual({
        date: '2026-11-09',
        deliveredEarnings: 100,
        cancelledEarnings: 50,
        // A return leg is never paid.
        otherEarnings: 0,
        penaltyTotal: 30,
        netTotal: 120,
        deliveries: 1,
      });
      expect(data.monthWeeks.map((week) => week.label)).toEqual([
        'W1', 'W2', 'W3', 'W4', 'W5', 'W6',
      ]);
      expect(data.monthWeeks[0]).toEqual({
        startDate: '2026-11-01',
        endDate: '2026-11-01',
        label: 'W1',
        ...emptyBucket,
      });
      expect(data.monthWeeks[2]).toEqual({
        startDate: '2026-11-09',
        endDate: '2026-11-15',
        label: 'W3',
        deliveredEarnings: 100,
        cancelledEarnings: 50,
        otherEarnings: 0,
        penaltyTotal: 30,
        netTotal: 120,
        deliveries: 1,
      });
      expect(data.monthWeeks[5]).toEqual({
        startDate: '2026-11-30',
        endDate: '2026-11-30',
        label: 'W6',
        ...emptyBucket,
      });
    });

    it('keeps prior-month days in weekDays but not in monthWeeks', async () => {
      vi.setSystemTime(new Date('2026-12-01T12:00:00+05:30'));
      mockRiderExists();
      mocks.mockFrom
        .mockReturnValueOnce(historyChain({
          data: [
            {
              id: 'd-nov',
              friendly_id: 'NOV',
              rider_earning: 40,
              distance_km: 2,
              delivered_at: '2026-11-30T04:00:00.000Z',
            },
            {
              id: 'd-dec',
              friendly_id: 'DEC',
              rider_earning: 60,
              distance_km: 2,
              delivered_at: '2026-12-01T04:00:00.000Z',
            },
          ],
        }))
        .mockReturnValueOnce(returnsChain({ data: [] }))
        .mockReturnValueOnce(cancelledChain({ data: [] }))
        .mockReturnValueOnce(settlementChain({ data: null }));

      const result = await getRiderEarningHistory(VALID_RIDER_ID, 'valid_token');
      const data = result.data!;

      expect(data.weekDays[0].date).toBe('2026-11-30');
      expect(data.weekDays[0].deliveredEarnings).toBe(40);
      expect(data.weekDays[1].date).toBe('2026-12-01');
      expect(data.weekDays[1].deliveredEarnings).toBe(60);

      expect(data.monthWeeks).toHaveLength(5);
      expect(data.monthWeeks[0].startDate).toBe('2026-12-01');
      expect(data.monthWeeks.reduce((sum, week) => sum + week.deliveries, 0)).toBe(1);
      expect(data.monthWeeks.some((week) => week.startDate === '2026-11-30')).toBe(false);
    });

    it('caps penalties at 50 and recent orders at 20, newest first', async () => {
      vi.setSystemTime(new Date('2026-11-09T12:00:00+05:30'));
      mockRiderExists();
      const base = Date.parse('2026-11-09T04:00:00.000Z');
      const deliveredRows = Array.from({ length: 21 }, (_, index) => ({
        id: `d-${index}`,
        friendly_id: `D${index}`,
        rider_earning: index === 20 ? null : 10,
        distance_km: index === 20 ? 4 : 2,
        delivered_at: new Date(base + index * 60_000).toISOString(),
      }));
      const returnRows = Array.from({ length: 51 }, (_, index) => ({
        id: `r-${index}`,
        order_id: VALID_ORDER_ID,
        status: 'returned',
        return_leg_earning: 0,
        penalty_amount: 10,
        penalty_reason: 'Late',
        confirmed_at: new Date(base + index * 60_000).toISOString(),
        orders: { friendly_id: `R${index}` },
      }));

      mocks.mockFrom
        .mockReturnValueOnce(historyChain({ data: deliveredRows }))
        .mockReturnValueOnce(returnsChain({ data: returnRows }))
        .mockReturnValueOnce(cancelledChain({ data: [] }))
        .mockReturnValueOnce(settlementChain({ data: null }));

      const result = await getRiderEarningHistory(VALID_RIDER_ID, 'valid_token');
      const data = result.data!;

      expect(data.penalties).toHaveLength(50);
      expect(data.penalties[0].id).toBe('r-50');
      expect(data.recentOrders).toHaveLength(20);
      expect(data.recentOrders[0].orderId).toBe('d-20');
      expect(data.recentOrders[0].amount).toBe(48);
      expect(data.weekDays[0].deliveredEarnings).toBe(48 + 20 * 10);
    });

    it('matches computeSettlementBreakdown for the same window rows', async () => {
      vi.setSystemTime(new Date('2026-11-09T12:00:00+05:30'));
      mockRiderExists();
      const deliveredRows = [
        { id: 'd-1', friendly_id: 'D1', rider_earning: 100, distance_km: 2, delivered_at: '2026-11-09T04:00:00.000Z' },
        { id: 'd-2', friendly_id: 'D2', rider_earning: null, distance_km: 4, delivered_at: '2026-11-09T04:10:00.000Z' },
        { id: 'd-3', friendly_id: 'D3', rider_earning: 50, distance_km: 3, delivered_at: '2026-11-09T04:20:00.000Z' },
      ];
      const cancelledRows = [
        { id: 'c-1', rider_earning: 49, cancellation_stage: 3, utf_at: null, updated_at: '2026-11-09T04:30:00.000Z' },
      ];
      const returnRows = [
        {
          id: 'r-1',
          order_id: VALID_ORDER_ID,
          status: 'returned',
          return_leg_earning: 49,
          penalty_amount: 410,
          penalty_reason: '410',
          confirmed_at: '2026-11-09T05:00:00.000Z',
          orders: { friendly_id: 'A12' },
        },
        {
          id: 'r-2',
          order_id: '99999999-8888-7777-6666-555555555555',
          status: 'force_closed',
          return_leg_earning: 0,
          penalty_amount: 30,
          penalty_reason: 'Handback never completed',
          confirmed_at: '2026-11-09T05:10:00.000Z',
          orders: [{ friendly_id: null }],
        },
      ];
      const expected = computeSettlementBreakdown(
        deliveredRows,
        cancelledRows,
        returnRows,
        { perKmRate: 12 },
      );

      mocks.mockFrom
        .mockReturnValueOnce(historyChain({ data: deliveredRows }))
        .mockReturnValueOnce(returnsChain({ data: returnRows }))
        .mockReturnValueOnce(cancelledChain({ data: cancelledRows }))
        .mockReturnValueOnce(settlementChain({ data: null }));

      const result = await getRiderEarningHistory(VALID_RIDER_ID, 'valid_token');
      const week = result.data!.weekDays.reduce((total, day) => ({
        deliveredEarnings: total.deliveredEarnings + day.deliveredEarnings,
        cancelledEarnings: total.cancelledEarnings + day.cancelledEarnings,
        otherEarnings: total.otherEarnings + day.otherEarnings,
        penaltyTotal: total.penaltyTotal + day.penaltyTotal,
        netTotal: total.netTotal + day.netTotal,
        deliveries: total.deliveries + day.deliveries,
      }), { ...emptyBucket });

      expect(week).toEqual({
        deliveredEarnings: expected.deliveredEarnings,
        cancelledEarnings: expected.cancelledLegEarnings,
        otherEarnings: 0,
        penaltyTotal: expected.penaltyTotal,
        netTotal: expected.netTotal,
        deliveries: deliveredRows.length,
      });
    });

    it('returns the current-week settlement without a last-week query', async () => {
      vi.setSystemTime(new Date('2026-11-09T12:00:00+05:30'));
      mockRiderExists();
      mocks.mockFrom
        .mockReturnValueOnce(historyChain({ data: [] }))
        .mockReturnValueOnce(returnsChain({ data: [] }))
        .mockReturnValueOnce(cancelledChain({ data: [] }))
        .mockReturnValueOnce(settlementChain({
          data: {
            total_amount: 69,
            settled_at: '2026-11-09T07:30:00.000Z',
            notes: 'paid in cash',
          },
        }));

      const result = await getRiderEarningHistory(VALID_RIDER_ID, 'valid_token');

      expect(result.data!.settlement).toEqual({
        settledAmount: 69,
        settledAt: '2026-11-09T07:30:00.000Z',
        notes: 'paid in cash',
      });
    });

    it('fails with a client-safe error on an invalid session', async () => {
      const result = await getRiderEarningHistory('not-a-uuid');

      expect(result).toEqual({ success: false, error: 'Invalid rider session' });
      expect(mocks.mockFrom).not.toHaveBeenCalled();
    });

    it('fails without DB reads when the session rider does not match', async () => {
      mocks.mockVerifyRiderToken.mockResolvedValueOnce({
        success: true,
        session: {
          id: 'ffffffff-eeee-dddd-cccc-bbbbbbbbbbbb',
          name: 'Other Rider',
          phone: '0000000000',
        },
      });

      const result = await getRiderEarningHistory(VALID_RIDER_ID, 'valid_token');

      expect(result).toEqual({
        success: false,
        error: 'Unauthorized: rider session does not match',
      });
      expect(mocks.mockFrom).not.toHaveBeenCalled();
    });

    it.each([
      ['delivered'],
      ['returns'],
      ['cancelled'],
      ['settlement'],
    ])('fails closed when the %s read errors', async (kind) => {
      mockRiderExists();
      const err = { message: 'boom' };
      mocks.mockFrom
        .mockReturnValueOnce(historyChain({ data: null, error: kind === 'delivered' ? err : null }))
        .mockReturnValueOnce(returnsChain({ data: null, error: kind === 'returns' ? err : null }))
        .mockReturnValueOnce(cancelledChain({ data: null, error: kind === 'cancelled' ? err : null }))
        .mockReturnValueOnce(settlementChain({ data: null, error: kind === 'settlement' ? err : null }));

      const result = await getRiderEarningHistory(VALID_RIDER_ID, 'valid_token');

      expect(result).toEqual({ success: false, error: 'Could not load earnings' });
    });
  });

  // ─── getRiderActiveOrder ──────────────────────────────────────────
  describe('getRiderActiveOrder', () => {
    it('should return null for invalid UUID', async () => {
      const result = await getRiderActiveOrder('bad-id');
      expect(result).toBeNull();
    });

    it('should return active order when one exists', async () => {
      const mockOrder = { id: VALID_ORDER_ID, order_status: 'out_for_delivery', rider_id: VALID_RIDER_ID };
      mocks.mockSingle.mockResolvedValueOnce({
        data: {
          id: VALID_RIDER_ID,
          rider_memberships: [{ id: 'membership-a', restaurant_id: TENANT_A, status: 'active' }],
        },
        error: null,
      });
      mocks.mockLimit.mockResolvedValueOnce({ data: [mockOrder], error: null });

      const result = await getRiderActiveOrder(VALID_RIDER_ID, 'valid_token');

      expect(result).toEqual(mockOrder);
    });

    it('should return null when no active order exists', async () => {
      mocks.mockLimit.mockResolvedValueOnce({ data: [], error: null });

      const result = await getRiderActiveOrder(VALID_RIDER_ID, 'valid_token');

      expect(result).toBeNull();
    });

    it('BUG-011: returns null when the rider has been deactivated', async () => {
      // verifyRiderExists gates on .eq('is_active', true) in SQL — a deactivated
      // rider yields the NOT-FOUND shape: { data: null, error }.
      mocks.mockSingle.mockReturnValueOnce(Promise.resolve({ data: null, error: { message: 'Rider not found' } }));

      const result = await getRiderActiveOrder(VALID_RIDER_ID, 'valid_token');

      expect(result).toBeNull();
      expect(mocks.mockFrom).not.toHaveBeenCalledWith('orders');
    });
  });

  // ─── getUnassignedOrders ──────────────────────────────────────────
  describe('getUnassignedOrders', () => {
    it('should return unassigned orders ordered by created_at', async () => {
      const mockOrders = [
        { id: '33333333-3333-3333-3333-333333333333', order_status: 'preparing', rider_id: null, lat: 24.79, lng: 85.01, created_at: new Date().toISOString(), prep_deadline: null },
        { id: '44444444-4444-4444-4444-444444444444', order_status: 'ready', rider_id: null, lat: 24.79, lng: 85.02, created_at: new Date().toISOString(), prep_deadline: null },
      ];
      // rider is_online true, 0 active, candidates = mockOrders, no rejections
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_online: true, rider_memberships: [{ id: 'membership-a', restaurant_id: TENANT_A, status: 'active' }] }, error: null }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }) }) }) }) })
        .mockReturnValueOnce(mockCandidateQuery(mockOrders))
        .mockReturnValueOnce(mockRejectionQuery([]));

      const result = await getUnassignedOrders('valid_token');

      expect(result).toEqual(mockOrders);
      expect(mocks.mockFrom).toHaveBeenCalledWith('orders');
    });

    it('should return empty array when no unassigned orders', async () => {
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_online: true, rider_memberships: [{ id: 'membership-a', restaurant_id: TENANT_A, status: 'active' }] }, error: null }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }) }) }) }) })
        .mockReturnValueOnce(mockCandidateQuery([]))
        .mockReturnValueOnce(mockRejectionQuery([]));

      const result = await getUnassignedOrders('valid_token');

      expect(result).toEqual([]);
    });

    it('should return empty array when rider is deactivated in database', async () => {
      mocks.mockVerifyRiderToken.mockResolvedValueOnce({ success: false, error: 'Invalid session' });

      const result = await getUnassignedOrders('valid_token');

      expect(result).toEqual([]);
    });

    it('GAP-7 [C7.1]: should exclude stale orders past prep_deadline + grace', async () => {
      const now = Date.now();
      const freshOrder = {
        id: '55555555-5555-5555-5555-555555555555',
        order_status: 'ready',
        rider_id: null,
        lat: 24.79,
        lng: 85.01,
        prep_deadline: new Date(now + 10 * 60 * 1000).toISOString(),
        created_at: new Date().toISOString(),
      };
      const staleOrder = {
        id: '66666666-6666-6666-6666-666666666666',
        order_status: 'ready',
        rider_id: null,
        lat: 24.79,
        lng: 85.02,
        prep_deadline: new Date(now - 25 * 60 * 1000).toISOString(),
        created_at: new Date().toISOString(),
      };
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_online: true, rider_memberships: [{ id: 'membership-a', restaurant_id: TENANT_A, status: 'active' }] }, error: null }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }) }) }) }) })
        .mockReturnValueOnce(mockCandidateQuery([freshOrder, staleOrder]))
        .mockReturnValueOnce(mockRejectionQuery([]));

      const result = await getUnassignedOrders('valid_token');

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('55555555-5555-5555-5555-555555555555');
    });
  });

  // ─── getOffersForRider (Gap 2) ─────────────────────────────────
  describe('getOffersForRider', () => {
    it('should return { success: false } on invalid token', async () => {
      mocks.mockVerifyRiderToken.mockResolvedValueOnce({ success: false, error: 'Invalid session' });

      const result = await getOffersForRider('bad_token');

      expect(result.success).toBe(false);
      expect(result.error).toBe('Invalid session');
    });

    it('offline rider → []', async () => {
      mocks.mockFrom.mockReturnValueOnce({
        select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_online: false }, error: null }) }) }),
      });

      const result = await getOffersForRider('valid_token');

      expect(result.success).toBe(true);
      expect(result.data).toEqual([]);
    });

    it('2 active orders → []', async () => {
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_online: true, rider_memberships: [{ id: 'membership-a', restaurant_id: TENANT_A, status: 'active' }] }, error: null }) }) }) })
        .mockReturnValueOnce({
          select: () => ({
            eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: [{ id: 'a' }, { id: 'b' }], error: null }) }) }) }),
          }),
        });

      const result = await getOffersForRider('valid_token');

      expect(result.success).toBe(true);
      expect(result.data).toEqual([]);
    });

    it('1 active out_for_delivery → []', async () => {
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_online: true, rider_memberships: [{ id: 'membership-a', restaurant_id: TENANT_A, status: 'active' }] }, error: null }) }) }) })
        .mockReturnValueOnce({
          select: () => ({
            eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: [{ id: 'active-1', order_status: 'out_for_delivery', lat: 24.79, lng: 85.01, distance_km: 2 }], error: null }) }) }) }),
          }),
        });

      const result = await getOffersForRider('valid_token');

      expect(result.success).toBe(true);
      expect(result.data).toEqual([]);
    });

    it('0 active → all candidates (non-stale, with lat/lng) including projected rider_earning', async () => {
      const candidates = [
        { id: '77777777-7777-7777-7777-777777777777', order_status: 'preparing', rider_id: null, lat: 24.79, lng: 85.01, distance_km: 2, rider_earning: 30, prep_deadline: null, created_at: new Date().toISOString() },
        { id: '88888888-8888-8888-8888-888888888888', order_status: 'ready', rider_id: null, lat: 24.79, lng: 85.02, distance_km: 3, rider_earning: null, prep_deadline: null, created_at: new Date().toISOString() },
      ];
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_online: true, rider_memberships: [{ id: 'membership-a', restaurant_id: TENANT_A, status: 'active' }] }, error: null }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }) }) }) }) })
        .mockReturnValueOnce(mockCandidateQuery(candidates))
        .mockReturnValueOnce(mockRejectionQuery([]));

      const result = await getOffersForRider('valid_token');

      expect(result.success).toBe(true);
      expect(result.data).toHaveLength(2);
      expect((result.data![0] as unknown as { rider_earning?: number }).rider_earning).toBe(30);
      expect((result.data![1] as unknown as { rider_earning?: number }).rider_earning).toBe(36);
    });

    it('1 active + non-batchable candidate → excluded', async () => {
      const active = [{ id: 'active-1', order_status: 'preparing', lat: 24.793, lng: 85.02, distance_km: 3.0, duration_seconds: 500, prep_deadline: '2099-01-01T00:00:00.000Z' }];
      const candidates = [
        { id: '99999999-9999-9999-9999-999999999999', order_status: 'preparing', rider_id: null, lat: 24.95, lng: 85.15, distance_km: 5.0, duration_seconds: 500, prep_deadline: '2099-01-01T00:00:00.000Z', created_at: new Date().toISOString() },
      ];
      const resto = { lat: 24.79, lng: 85.01 };
      const first = { lat: 24.793, lng: 85.02 };
      const second = { lat: 24.95, lng: 85.15 };
      const m = new Map<string, { distanceKm: number; durationSeconds: number }>();
      m.set(matrixLegKey(resto, first), { distanceKm: 3.0, durationSeconds: Math.round(3.0 / 22 * 3600) });
      m.set(matrixLegKey(first, second), { distanceKm: 20.0, durationSeconds: Math.round(20.0 / 22 * 3600) });
      m.set(matrixLegKey(resto, second), { distanceKm: 5.0, durationSeconds: Math.round(5.0 / 22 * 3600) });
      distanceMocks.getGoogleMapsRouteMatrixData.mockResolvedValueOnce(m);

      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_online: true, rider_memberships: [{ id: 'membership-a', restaurant_id: TENANT_A, status: 'active' }] }, error: null }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: active, error: null }) }) }) }) }) })
        .mockReturnValueOnce(mockCandidateQuery(candidates))
        .mockReturnValueOnce(mockRejectionQuery([]));

      const result = await getOffersForRider('valid_token');

      expect(result.success).toBe(true);
      expect(result.data).toEqual([]);
    });

    it('1 active order → no offers, even for a batchable candidate (solo only)', async () => {
      const active = [{ id: 'active-1', order_status: 'preparing', lat: 24.793, lng: 85.02, distance_km: 3.0, duration_seconds: 500, prep_deadline: '2099-01-01T00:00:00.000Z' }];

      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_online: true, rider_memberships: [{ id: 'membership-a', restaurant_id: TENANT_A, status: 'active' }] }, error: null }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: active, error: null }) }) }) }) }) });

      const result = await getOffersForRider('valid_token');

      expect(result.success).toBe(true);
      expect(result.data).toEqual([]);
      // The feed never asks for a route once the rider is carrying an order.
      expect(distanceMocks.getGoogleMapsRouteMatrixData).not.toHaveBeenCalled();
      expect(mocks.mockFrom).toHaveBeenCalledTimes(2);
    });

    it('rejected within cooldown → excluded', async () => {
      const candidates = [
        { id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', order_status: 'preparing', rider_id: null, lat: 24.79, lng: 85.01, distance_km: 2, prep_deadline: null, created_at: new Date().toISOString() },
      ];
      const rejections = [{ order_id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', rejected_at: new Date().toISOString() }];

      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_online: true, rider_memberships: [{ id: 'membership-a', restaurant_id: TENANT_A, status: 'active' }] }, error: null }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }) }) }) }) })
        .mockReturnValueOnce(mockCandidateQuery(candidates))
        .mockReturnValueOnce(mockRejectionQuery(rejections));

      const result = await getOffersForRider('valid_token');

      expect(result.success).toBe(true);
      expect(result.data).toEqual([]);
    });

    it('rejection older than cooldown → included', async () => {
      const candidates = [
        { id: 'cccccccc-cccc-cccc-cccc-cccccccccccc', order_status: 'preparing', rider_id: null, lat: 24.79, lng: 85.01, distance_km: 2, prep_deadline: null, created_at: new Date().toISOString() },
      ];
      const oldRejectedAt = new Date(Date.now() - (OFFER_REJECT_COOLDOWN_SECONDS + 10) * 1000).toISOString();
      const rejections = [{ order_id: 'cccccccc-cccc-cccc-cccc-cccccccccccc', rejected_at: oldRejectedAt }];

      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_online: true, rider_memberships: [{ id: 'membership-a', restaurant_id: TENANT_A, status: 'active' }] }, error: null }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }) }) }) }) })
        .mockReturnValueOnce(mockCandidateQuery(candidates))
        .mockReturnValueOnce(mockRejectionQuery(rejections));

      const result = await getOffersForRider('valid_token');

      expect(result.success).toBe(true);
      expect(result.data).toHaveLength(1);
    });

    it('excludes candidates with null lat/lng', async () => {
      const candidates = [
        { id: 'dddddddd-dddd-dddd-dddd-dddddddddddd', order_status: 'preparing', rider_id: null, lat: null, lng: null, distance_km: 2, prep_deadline: null, created_at: new Date().toISOString() },
        { id: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', order_status: 'preparing', rider_id: null, lat: 24.79, lng: 85.01, distance_km: 2, prep_deadline: null, created_at: new Date().toISOString() },
      ];
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_online: true, rider_memberships: [{ id: 'membership-a', restaurant_id: TENANT_A, status: 'active' }] }, error: null }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }) }) }) }) })
        .mockReturnValueOnce(mockCandidateQuery(candidates))
        .mockReturnValueOnce(mockRejectionQuery([]));

      const result = await getOffersForRider('valid_token');

      expect(result.success).toBe(true);
      expect(result.data).toHaveLength(1);
      expect(result.data![0].id).toBe('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee');
    });

    it('a rider holding an order gets no offers on repeat polls (no route lookups)', async () => {
      const active = [{ id: 'active-cache-1', order_status: 'preparing', lat: 24.793, lng: 85.02, distance_km: 3.0, duration_seconds: 500, prep_deadline: '2099-01-01T00:00:00.000Z' }];

      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_online: true, rider_memberships: [{ id: 'membership-a', restaurant_id: TENANT_A, status: 'active' }] }, error: null }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: active, error: null }) }) }) }) }) });

      const firstRes = await getOffersForRider('valid_token');
      expect(firstRes.success).toBe(true);
      expect(firstRes.data).toEqual([]);

      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_online: true, rider_memberships: [{ id: 'membership-a', restaurant_id: TENANT_A, status: 'active' }] }, error: null }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: active, error: null }) }) }) }) }) });

      const second = await getOffersForRider('valid_token');
      expect(second.success).toBe(true);
      expect(second.data).toEqual([]);
      expect(distanceMocks.getGoogleMapsRouteMatrixData).not.toHaveBeenCalled();
    });

    it('excludes candidates that are booked for Rapido', async () => {
      const candidates = [
        { id: '11110000-1111-1111-1111-111111111111', order_status: 'preparing', rider_id: null, rapido_booked_at: '2026-09-21T18:00:00Z', lat: 24.79, lng: 85.01, distance_km: 2, prep_deadline: null, created_at: new Date().toISOString() },
        { id: '22220000-2222-2222-2222-222222222222', order_status: 'preparing', rider_id: null, rapido_booked_at: null, lat: 24.79, lng: 85.02, distance_km: 2, prep_deadline: null, created_at: new Date().toISOString() },
      ];
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_online: true, rider_memberships: [{ id: 'membership-a', restaurant_id: TENANT_A, status: 'active' }] }, error: null }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }) }) }) }) })
        .mockReturnValueOnce(mockCandidateQuery(candidates))
        .mockReturnValueOnce(mockRejectionQuery([]));

      const result = await getOffersForRider('valid_token');

      expect(result.success).toBe(true);
      expect(result.data).toHaveLength(1);
      expect(result.data![0].id).toBe('22220000-2222-2222-2222-222222222222');
    });
  });

  // ─── S2-03: tenant-scoped offers and solo accept ───────────────
  describe('S2-03 tenant-scoped offers', () => {
    it('scopes both the active-order check and the candidate feed to the membership tenant', async () => {
      const candidateEq: Array<[string, unknown]> = [];
      const activeEq: Array<[string, unknown]> = [];
      let ordersCall = 0;

      const riderChain = {
        select: () => ({
          eq: () => ({
            single: () =>
              Promise.resolve({
                data: {
                  is_online: true,
                  rider_memberships: [
                    { id: 'membership-a', restaurant_id: TENANT_A, status: 'active' },
                  ],
                },
                error: null,
              }),
          }),
        }),
      };

      const ordersChain = (kind: 'active' | 'candidates') => {
        const chain: Record<string, unknown> = {};
        chain.select = () => chain;
        chain.eq = (col: string, val: unknown) => {
          (kind === 'active' ? activeEq : candidateEq).push([col, val]);
          return chain;
        };
        chain.is = () => chain;
        chain.in = () => chain;
        chain.not = () => chain;
        chain.order = () => Promise.resolve({ data: [], error: null });
        chain.limit = () => Promise.resolve({ data: [], error: null });
        return chain;
      };

      const rejectionChain: Record<string, unknown> = {
        select: () => rejectionChain,
        eq: () => rejectionChain,
      };
      rejectionChain.then = (resolve: (v: unknown) => void) =>
        resolve({ data: [], error: null });

      mocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'riders') return riderChain;
        if (table === 'rider_offer_rejections') return rejectionChain;
        if (table === 'orders') {
          ordersCall += 1;
          return ordersChain(ordersCall === 1 ? 'active' : 'candidates');
        }
        throw new Error(`unexpected table: ${table}`);
      });

      const result = await getOffersForRider('valid_token');

      expect(result.success).toBe(true);
      expect(activeEq).toContainEqual(['restaurant_id', TENANT_A]);
      expect(candidateEq).toContainEqual(['restaurant_id', TENANT_A]);
      // The candidate feed only asks for unassigned, non-Rapido preparing/ready rows.
      expect(candidateEq).not.toContainEqual(['restaurant_id', TENANT_B]);
    });

    it('returns no offers when the rider has no active membership', async () => {
      mocks.mockFrom.mockReturnValueOnce({
        select: () => ({
          eq: () => ({
            single: () => Promise.resolve({ data: { is_online: true, rider_memberships: [] }, error: null }),
          }),
        }),
      });

      const result = await getOffersForRider('valid_token');

      expect(result.success).toBe(true);
      expect(result.data).toEqual([]);
      expect(mocks.mockFrom).toHaveBeenCalledTimes(1);
    });

    it('#151: threads order.created_at as placedAt on legacy null-earning offer projection', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-27T16:35:00.000Z')); // 22:05 IST (outside peak)
      try {
        const { getRiderPayoutConfig } = await import('@/lib/riderPayoutConfig');
        vi.mocked(getRiderPayoutConfig).mockResolvedValueOnce({
          perKmRate: 12,
          returnPayEnabled: false,
          returnPayPerKm: 3,
          peakPayEnabled: true,
          peakPayStart: '19:00',
          peakPayEnd: '22:00',
          peakPayAmount: 25,
        });

        const riderChain = {
          select: () => ({
            eq: () => ({
              single: () =>
                Promise.resolve({
                  data: {
                    is_online: true,
                    rider_memberships: [{ id: 'm1', restaurant_id: TENANT_A, status: 'active' }],
                  },
                  error: null,
                }),
            }),
          }),
        };
        let ordersCall = 0;
        const ordersChain = (kind: 'active' | 'candidates') => {
          const chain: Record<string, unknown> = {
            select: () => chain,
            eq: () => chain,
            is: () => chain,
            in: () => chain,
            not: () => chain,
            order: () =>
              Promise.resolve({
                data:
                  kind === 'candidates'
                    ? [
                        {
                          id: 'o-legacy',
                          order_status: 'ready',
                          rider_id: null,
                          lat: 24.79,
                          lng: 85.01,
                          distance_km: 3,
                          duration_seconds: 600,
                          prep_deadline: null,
                          created_at: '2026-12-27T16:25:00.000Z', // 21:55 IST (inside peak, not stale)
                          rapido_booked_at: null,
                          rider_earning: null,
                        },
                      ]
                    : [],
                error: null,
              }),
            limit: () => Promise.resolve({ data: [], error: null }),
          };
          return chain;
        };
        const rejectionChain: Record<string, unknown> = {
          select: () => rejectionChain,
          eq: () => rejectionChain,
          then: (resolve: (v: unknown) => void) => resolve({ data: [], error: null }),
        };

        mocks.mockFrom.mockImplementation((table: string) => {
          if (table === 'riders') return riderChain;
          if (table === 'rider_offer_rejections') return rejectionChain;
          if (table === 'orders') {
            ordersCall += 1;
            return ordersChain(ordersCall === 1 ? 'active' : 'candidates');
          }
          throw new Error(`unexpected table: ${table}`);
        });

        const result = await getOffersForRider('valid_token');
        expect(result.success).toBe(true);
        // 3 * 12 = 36 + 25 peak = 61
        expect((result.data?.[0] as { rider_earning?: number }).rider_earning).toBe(61);
      } finally {
        vi.useRealTimers();
      }
    });

    it('active orders expose the customer phone after accept; offers never do', async () => {
      const riderWithMembership = {
        select: () => ({
          eq: () => ({
            eq: () => ({
              single: () =>
                Promise.resolve({
                  data: {
                    id: VALID_RIDER_ID,
                    rider_memberships: [
                      { id: 'membership-a', restaurant_id: TENANT_A, status: 'active' },
                    ],
                  },
                  error: null,
                }),
            }),
          }),
        }),
      };
      const activeOrdersChain = {
        select: () => {
          const chain: Record<string, unknown> = {};
          chain.eq = () => chain;
          chain.not = () => chain;
          chain.order = () => chain;
          chain.limit = () =>
            Promise.resolve({
              data: [
                {
                  id: VALID_ORDER_ID,
                  friendly_id: 'F-1',
                  order_status: 'out_for_delivery',
                  pickup_otp_verified_at: '2027-01-01T10:00:00.000Z',
                  customer_name: 'Asha',
                  customer_phone: '9876543210',
                  delivery_address: '12 Test Street',
                },
              ],
              error: null,
            });
          return chain;
        },
      };

      mocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'riders') return riderWithMembership;
        if (table === 'orders') return activeOrdersChain;
        throw new Error(`unexpected table: ${table}`);
      });

      const active = await getRiderActiveOrders(VALID_RIDER_ID, 'valid_token');

      expect(active.data).toHaveLength(1);
      expect(active.data[0].customer_phone).toBe('9876543210');
    });

    it('24h history never selects the customer phone', async () => {
      const selectArgs: string[] = [];
      const riderWithMembership = {
        select: () => ({
          eq: () => ({
            eq: () => ({
              single: () =>
                Promise.resolve({
                  data: {
                    id: VALID_RIDER_ID,
                    rider_memberships: [
                      { id: 'membership-a', restaurant_id: TENANT_A, status: 'active' },
                    ],
                  },
                  error: null,
                }),
            }),
          }),
        }),
      };
      const historyChain = {
        select: (cols: string) => {
          selectArgs.push(cols);
          const chain: Record<string, unknown> = {};
          chain.eq = () => chain;
          chain.in = () => chain;
          chain.gte = () => chain;
          chain.order = () => chain;
          chain.limit = () => Promise.resolve({ data: [], error: null });
          return chain;
        },
      };

      mocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'riders') return riderWithMembership;
        if (table === 'orders') return historyChain;
        throw new Error(`unexpected table: ${table}`);
      });

      const result = await getRider24HHistory('valid_token', VALID_RIDER_ID);

      expect(result.success).toBe(true);
      expect(selectArgs.length).toBeGreaterThan(0);
      for (const cols of selectArgs) {
        expect(cols).not.toMatch(/customer_phone|rider_phone/);
      }
    });
  });

  // ─── rejectOffer ───────────────────────────────────────────────
  describe('rejectOffer', () => {
    let upsertSpy: ReturnType<typeof vi.fn>;

    function mockRejectFlow(options: {
      membership?: unknown;
      order?: unknown;
      upsertError?: { message: string } | null;
    } = {}) {
      upsertSpy = vi.fn(() => Promise.resolve({ error: options.upsertError ?? null }));

      const membership =
        options.membership === undefined
          ? [{ id: 'membership-a', restaurant_id: TENANT_A, status: 'active' }]
          : options.membership;

      mocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'riders') {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: { id: VALID_RIDER_ID, rider_memberships: membership },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'orders') {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: options.order === undefined ? { id: VALID_ORDER_ID } : options.order,
                    error: null,
                  }),
                }),
              }),
            }),
          };
        }
        if (table === 'rider_offer_rejections') {
          return { upsert: upsertSpy };
        }
        throw new Error(`unexpected table: ${table}`);
      });
    }

    it('upserts a tenant-carrying rejection and deletes old rows', async () => {
      mockRejectFlow();

      const result = await rejectOffer('valid_token', VALID_ORDER_ID);

      expect(result.success).toBe(true);
      expect(upsertSpy).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            rider_id: VALID_RIDER_ID,
            order_id: VALID_ORDER_ID,
            restaurant_id: TENANT_A,
          }),
        ],
        { onConflict: 'rider_id,order_id' },
      );
      // The global 24h retention sweep still runs (service-role maintenance).
      expect(mocks.mockRpc).toHaveBeenCalledWith(
        'purge_rider_offer_rejections',
        expect.objectContaining({ p_cutoff: expect.any(String) }),
      );
    });

    it('refuses when the rider has no active membership', async () => {
      mockRejectFlow({ membership: [] });

      const result = await rejectOffer('valid_token', VALID_ORDER_ID);

      expect(result).toEqual({ success: false, error: 'No active restaurant membership' });
      expect(upsertSpy).not.toHaveBeenCalled();
    });

    it('refuses an order outside the rider active tenant', async () => {
      mockRejectFlow({ order: null });

      const result = await rejectOffer('valid_token', VALID_ORDER_ID);

      expect(result).toEqual({ success: false, error: 'Order not found' });
      expect(upsertSpy).not.toHaveBeenCalled();
    });

    it('should return { success: false } on invalid token', async () => {
      mocks.mockVerifyRiderToken.mockResolvedValueOnce({ success: false, error: 'Invalid session' });

      const result = await rejectOffer('bad_token', VALID_ORDER_ID);

      expect(result.success).toBe(false);
      expect(mocks.mockFrom).not.toHaveBeenCalled();
    });

    it('should return { success: false } on invalid orderId UUID', async () => {
      const result = await rejectOffer('valid_token', 'not-a-uuid');

      expect(result.success).toBe(false);
      expect(result.error).toBe('Invalid order ID');
      expect(mocks.mockFrom).not.toHaveBeenCalledWith('rider_offer_rejections');
    });

    it('should return error when upsert fails', async () => {
      mockRejectFlow({ upsertError: { message: 'upsert failed' } });

      const result = await rejectOffer('valid_token', VALID_ORDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('upsert failed');
    });

    it('should still succeed when the retention sweep fails (best-effort)', async () => {
      mockRejectFlow();
      mocks.mockRpc.mockResolvedValueOnce({ error: { message: 'purge failed' } });

      const result = await rejectOffer('valid_token', VALID_ORDER_ID);

      expect(result.success).toBe(true);
    });
  });

  // ─── getRider24HHistory ───────────────────────────────────────────
  describe('getRider24HHistory', () => {
    it('should reject when rider session is invalid', async () => {
      mocks.mockVerifyRiderToken.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

      const result = await getRider24HHistory('valid_token', VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
    });

    it('should reject when rider session ID does not match riderId param', async () => {
      mocks.mockVerifyRiderToken.mockResolvedValueOnce({
        success: true,
        session: { id: 'different-rider-id', name: 'Other', phone: '1111111111' },
      });

      const result = await getRider24HHistory('valid_token', VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized: rider session does not match');
    });

    it('should reject invalid UUID', async () => {
      const result = await getRider24HHistory('valid_token', 'bad-id');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Invalid rider ID');
    });

    it('should fetch delivered orders from last 24 hours', async () => {
      mockRiderExists();
      const mockOrders = [
        { id: 'order-1', friendly_id: 'F1', customer_name: 'John', delivery_address: 'Addr 1', distance_km: 1.5, rider_earning: 41, delivered_at: new Date().toISOString() }
      ];
      mocks.mockLimit.mockResolvedValueOnce({ data: mockOrders, error: null });

      const result = await getRider24HHistory('valid_token', VALID_RIDER_ID);

      expect(result.success).toBe(true);
      expect(result.data).toEqual(mockOrders);
    });

    it('should return error on query failure', async () => {
      mockRiderExists();
      mocks.mockLimit.mockResolvedValueOnce({ data: null, error: { message: 'Database error' } });

      const result = await getRider24HHistory('valid_token', VALID_RIDER_ID);

      expect(result.success).toBe(false);
      expect(result.error).toBe('Database error');
    });

    it('times out a hung history read instead of blocking the tab', async () => {
      mockRiderExists();
      mocks.mockLimit.mockReturnValueOnce(new Promise(() => {}));

      vi.useFakeTimers();
      try {
        const pending = getRider24HHistory('valid_token', VALID_RIDER_ID);
        await vi.advanceTimersByTimeAsync(0);
        await vi.advanceTimersByTimeAsync(6_000);
        const result = await pending;

        expect(result.success).toBe(false);
        expect(result.error).toBe('History request timed out');
        expect(result.data).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
