// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { NextRequest } from 'next/server';

const hoisted = vi.hoisted(() => ({
  verifyAdminSession: vi.fn(),
  resolveReadTenant: vi.fn(),
  readBatchRecommendations: vi.fn(),
  readLostBatchAlerts: vi.fn(),
  readPendingReturnOrderIds: vi.fn(),
  readOrderPickupCode: vi.fn(),
  readRiderInfoById: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: hoisted.verifyAdminSession,
}));

vi.mock('@/lib/requestTenant', () => ({
  resolveReadTenant: hoisted.resolveReadTenant,
}));

vi.mock('@/lib/ownerAdvisoriesRead', () => ({
  readBatchRecommendations: hoisted.readBatchRecommendations,
  readLostBatchAlerts: hoisted.readLostBatchAlerts,
  readPendingReturnOrderIds: hoisted.readPendingReturnOrderIds,
}));

vi.mock('@/lib/ownerOrderDetailsRead', () => ({
  readOrderPickupCode: hoisted.readOrderPickupCode,
  readRiderInfoById: hoisted.readRiderInfoById,
}));

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), log: vi.fn() },
}));

import {
  GET as getBatchRecommendationsRoute,
  dynamic as recDynamic,
} from '@/app/api/admin/batch-recommendations/route';
import {
  GET as getLostBatchAlertsRoute,
  dynamic as alertsDynamic,
} from '@/app/api/admin/lost-batch-alerts/route';
import {
  GET as getPendingReturnsRoute,
  dynamic as returnsDynamic,
} from '@/app/api/admin/pending-returns/route';
import {
  GET as getPickupCodeRoute,
  dynamic as pickupDynamic,
} from '@/app/api/admin/orders/[orderId]/pickup-code/route';
import {
  GET as getRiderInfoRoute,
  dynamic as riderDynamic,
} from '@/app/api/admin/riders/[riderId]/route';

const PATH_TENANT = { ok: true as const, tenantId: 'tenant-a', source: 'path' as const };
const VALID_ORDER_ID = '11111111-2222-4333-8444-555555555555';
const VALID_RIDER_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

function makeReq(path: string): NextRequest {
  return new NextRequest(`http://localhost${path}`, { method: 'GET' });
}

describe('Admin advisories & panel GET route handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    hoisted.resolveReadTenant.mockResolvedValue(PATH_TENANT);
    hoisted.readBatchRecommendations.mockResolvedValue({ success: true, data: [] });
    hoisted.readLostBatchAlerts.mockResolvedValue({ success: true, data: [] });
    hoisted.readPendingReturnOrderIds.mockResolvedValue({ success: true, data: [] });
    hoisted.readOrderPickupCode.mockResolvedValue({ success: true, data: { code: null } });
    hoisted.readRiderInfoById.mockResolvedValue(null);
  });

  it('marks all 5 route handlers force-dynamic', () => {
    expect(recDynamic).toBe('force-dynamic');
    expect(alertsDynamic).toBe('force-dynamic');
    expect(returnsDynamic).toBe('force-dynamic');
    expect(pickupDynamic).toBe('force-dynamic');
    expect(riderDynamic).toBe('force-dynamic');
  });

  describe('GET /api/admin/batch-recommendations', () => {
    it('returns 401 without querying when session is missing', async () => {
      hoisted.verifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      const res = await getBatchRecommendationsRoute();
      expect(res.status).toBe(401);
      await expect(res.json()).resolves.toEqual({ success: false, error: 'Unauthorized' });
      expect(hoisted.readBatchRecommendations).not.toHaveBeenCalled();
    });

    it('returns 400 when the path slug is invalid', async () => {
      hoisted.resolveReadTenant.mockResolvedValueOnce({
        ok: false,
        kind: 'invalid-slug',
        error: 'Unknown restaurant',
      });
      const res = await getBatchRecommendationsRoute();
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({
        success: false,
        error: 'Unknown restaurant',
      });
      expect(hoisted.readBatchRecommendations).not.toHaveBeenCalled();
    });

    it('returns 400 on apex without a bridge tenant instead of reading unscoped', async () => {
      hoisted.resolveReadTenant.mockResolvedValueOnce({
        ok: false,
        kind: 'no-bridge-tenant',
        error: 'Unknown restaurant',
      });
      const res = await getBatchRecommendationsRoute();
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({
        success: false,
        error: 'Unknown restaurant',
      });
      expect(hoisted.readBatchRecommendations).not.toHaveBeenCalled();
    });

    it('returns 200 payload scoped to the path tenant on success', async () => {
      const sample = [
        {
          kind: 'combine',
          orderBId: 'b1',
          riderId: 'r1',
          riderName: 'A',
          orderAId: 'a1',
          tripKm: 2.5,
        },
      ];
      hoisted.readBatchRecommendations.mockResolvedValueOnce({ success: true, data: sample });
      const res = await getBatchRecommendationsRoute();
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      await expect(res.json()).resolves.toEqual({ success: true, data: sample });
      expect(hoisted.readBatchRecommendations).toHaveBeenCalledWith('tenant-a');
    });

    it('returns 500 without leaking DB error or thrown message', async () => {
      hoisted.readBatchRecommendations.mockResolvedValueOnce({
        success: false,
        error: 'relation "orders" secret',
      });
      const res1 = await getBatchRecommendationsRoute();
      expect(res1.status).toBe(500);
      await expect(res1.json()).resolves.toEqual({
        success: false,
        error: 'Failed to load batch recommendations',
      });

      hoisted.readBatchRecommendations.mockRejectedValueOnce(new Error('secret stack'));
      const res2 = await getBatchRecommendationsRoute();
      expect(res2.status).toBe(500);
      await expect(res2.json()).resolves.toEqual({
        success: false,
        error: 'Failed to load batch recommendations',
      });
    });
  });

  describe('GET /api/admin/lost-batch-alerts', () => {
    it('returns 401 without querying when session is missing', async () => {
      hoisted.verifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      const res = await getLostBatchAlertsRoute();
      expect(res.status).toBe(401);
      await expect(res.json()).resolves.toEqual({ success: false, error: 'Unauthorized' });
      expect(hoisted.readLostBatchAlerts).not.toHaveBeenCalled();
    });

    it('returns 200 payload scoped to the path tenant on success', async () => {
      const sample = [
        {
          kind: 'merge',
          riderId: 'r1',
          riderName: 'A',
          orderAId: 'a1',
          orderBId: 'b1',
          tripKm: 2,
          soloA: 20,
          soloB: 20,
          tripEarning: 32,
        },
      ];
      hoisted.readLostBatchAlerts.mockResolvedValueOnce({ success: true, data: sample });
      const res = await getLostBatchAlertsRoute();
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      await expect(res.json()).resolves.toEqual({ success: true, data: sample });
      expect(hoisted.readLostBatchAlerts).toHaveBeenCalledWith('tenant-a');
    });

    it('scopes apex reads to the configured deployment bridge tenant', async () => {
      hoisted.resolveReadTenant.mockResolvedValueOnce({
        ok: true,
        tenantId: 'bridge-a',
        source: 'bridge',
      });
      const res = await getLostBatchAlertsRoute();
      expect(res.status).toBe(200);
      expect(hoisted.readLostBatchAlerts).toHaveBeenCalledWith('bridge-a');
    });

    it('returns 500 without leaking internal details', async () => {
      hoisted.readLostBatchAlerts.mockRejectedValueOnce(new Error('pg password leaked'));
      const res = await getLostBatchAlertsRoute();
      expect(res.status).toBe(500);
      await expect(res.json()).resolves.toEqual({
        success: false,
        error: 'Failed to load lost-batch alerts',
      });
    });
  });

  describe('GET /api/admin/pending-returns', () => {
    it('returns 401 without querying when session is missing', async () => {
      hoisted.verifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      const res = await getPendingReturnsRoute();
      expect(res.status).toBe(401);
      await expect(res.json()).resolves.toEqual({ success: false, error: 'Unauthorized' });
      expect(hoisted.readPendingReturnOrderIds).not.toHaveBeenCalled();
    });

    it('returns 200 payload scoped to the path tenant on success', async () => {
      hoisted.readPendingReturnOrderIds.mockResolvedValueOnce({
        success: true,
        data: [VALID_ORDER_ID],
      });
      const res = await getPendingReturnsRoute();
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      await expect(res.json()).resolves.toEqual({ success: true, data: [VALID_ORDER_ID] });
      expect(hoisted.readPendingReturnOrderIds).toHaveBeenCalledWith('tenant-a');
    });

    it('returns 500 without leaking internal details', async () => {
      hoisted.readPendingReturnOrderIds.mockResolvedValueOnce({
        success: false,
        error: 'internal pg err',
      });
      const res = await getPendingReturnsRoute();
      expect(res.status).toBe(500);
      await expect(res.json()).resolves.toEqual({
        success: false,
        error: 'Failed to load pending returns',
      });
    });
  });

  describe('GET /api/admin/orders/[orderId]/pickup-code', () => {
    it('returns 401 without reading pickup code when session is missing', async () => {
      hoisted.verifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      const res = await getPickupCodeRoute(
        makeReq(`/api/admin/orders/${VALID_ORDER_ID}/pickup-code`),
        { params: Promise.resolve({ orderId: VALID_ORDER_ID }) },
      );
      expect(res.status).toBe(401);
      await expect(res.json()).resolves.toEqual({ success: false, error: 'Unauthorized' });
      expect(hoisted.readOrderPickupCode).not.toHaveBeenCalled();
    });

    it('returns 400 on invalid order UUID', async () => {
      const res = await getPickupCodeRoute(makeReq('/api/admin/orders/not-a-uuid/pickup-code'), {
        params: Promise.resolve({ orderId: 'not-a-uuid' }),
      });
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ success: false, error: 'Invalid order ID' });
      expect(hoisted.readOrderPickupCode).not.toHaveBeenCalled();
    });

    it('returns 400 on apex without a bridge tenant before reading a pickup code', async () => {
      hoisted.resolveReadTenant.mockResolvedValueOnce({
        ok: false,
        kind: 'no-bridge-tenant',
        error: 'Unknown restaurant',
      });
      const res = await getPickupCodeRoute(
        makeReq(`/api/admin/orders/${VALID_ORDER_ID}/pickup-code`),
        { params: Promise.resolve({ orderId: VALID_ORDER_ID }) },
      );
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({
        success: false,
        error: 'Unknown restaurant',
      });
      expect(hoisted.readOrderPickupCode).not.toHaveBeenCalled();
    });

    it('returns 404 when order is not found', async () => {
      hoisted.readOrderPickupCode.mockResolvedValueOnce({
        success: false,
        error: 'Order not found',
      });
      const res = await getPickupCodeRoute(
        makeReq(`/api/admin/orders/${VALID_ORDER_ID}/pickup-code`),
        { params: Promise.resolve({ orderId: VALID_ORDER_ID }) },
      );
      expect(res.status).toBe(404);
      await expect(res.json()).resolves.toEqual({ success: false, error: 'Order not found' });
    });

    it('returns 200 with code payload scoped to the path tenant', async () => {
      hoisted.readOrderPickupCode.mockResolvedValueOnce({ success: true, data: { code: '7391' } });
      const res = await getPickupCodeRoute(
        makeReq(`/api/admin/orders/${VALID_ORDER_ID}/pickup-code`),
        { params: Promise.resolve({ orderId: VALID_ORDER_ID }) },
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      await expect(res.json()).resolves.toEqual({ success: true, data: { code: '7391' } });
      expect(hoisted.readOrderPickupCode).toHaveBeenCalledWith(VALID_ORDER_ID, 'tenant-a');
    });

    it('returns 500 without leaking unexpected error details', async () => {
      hoisted.readOrderPickupCode.mockRejectedValueOnce(new Error('secret key error'));
      const res = await getPickupCodeRoute(
        makeReq(`/api/admin/orders/${VALID_ORDER_ID}/pickup-code`),
        { params: Promise.resolve({ orderId: VALID_ORDER_ID }) },
      );
      expect(res.status).toBe(500);
      await expect(res.json()).resolves.toEqual({
        success: false,
        error: 'Failed to load pickup code',
      });
    });
  });

  describe('GET /api/admin/riders/[riderId]', () => {
    it('returns 401 without reading rider when session is missing', async () => {
      hoisted.verifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      const res = await getRiderInfoRoute(makeReq(`/api/admin/riders/${VALID_RIDER_ID}`), {
        params: Promise.resolve({ riderId: VALID_RIDER_ID }),
      });
      expect(res.status).toBe(401);
      await expect(res.json()).resolves.toEqual({ success: false, error: 'Unauthorized' });
      expect(hoisted.readRiderInfoById).not.toHaveBeenCalled();
    });

    it('returns 400 on invalid rider UUID', async () => {
      const res = await getRiderInfoRoute(makeReq('/api/admin/riders/bad-id'), {
        params: Promise.resolve({ riderId: 'bad-id' }),
      });
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ success: false, error: 'Invalid rider ID' });
      expect(hoisted.readRiderInfoById).not.toHaveBeenCalled();
    });

    it('returns 200 with rider info or null when not found', async () => {
      const info = { name: 'Ravi', phone: '9876543210', is_online: true };
      hoisted.readRiderInfoById.mockResolvedValueOnce(info);
      const res1 = await getRiderInfoRoute(makeReq(`/api/admin/riders/${VALID_RIDER_ID}`), {
        params: Promise.resolve({ riderId: VALID_RIDER_ID }),
      });
      expect(res1.status).toBe(200);
      expect(res1.headers.get('cache-control')).toBe('no-store');
      await expect(res1.json()).resolves.toEqual({ success: true, data: info });

      hoisted.readRiderInfoById.mockResolvedValueOnce(null);
      const res2 = await getRiderInfoRoute(makeReq(`/api/admin/riders/${VALID_RIDER_ID}`), {
        params: Promise.resolve({ riderId: VALID_RIDER_ID }),
      });
      expect(res2.status).toBe(200);
      await expect(res2.json()).resolves.toEqual({ success: true, data: null });
    });

    it('returns 500 without leaking unexpected error details', async () => {
      hoisted.readRiderInfoById.mockRejectedValueOnce(new Error('db host leaked'));
      const res = await getRiderInfoRoute(makeReq(`/api/admin/riders/${VALID_RIDER_ID}`), {
        params: Promise.resolve({ riderId: VALID_RIDER_ID }),
      });
      expect(res.status).toBe(500);
      await expect(res.json()).resolves.toEqual({
        success: false,
        error: 'Failed to load rider info',
      });
    });
  });
});
