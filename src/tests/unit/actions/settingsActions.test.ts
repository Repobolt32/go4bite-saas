import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockEq: vi.fn(),
  mockSelect: vi.fn(),
  mockSingle: vi.fn(),
  mockUpdate: vi.fn(),
  mockFrom: vi.fn(),
  mockHeaders: vi.fn(),
  mockRateLimit: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
  },
}));

vi.mock('next/headers', () => ({
  headers: mocks.mockHeaders,
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: mocks.mockRateLimit,
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: vi.fn(),
}));

import { getAppSettings, updateAppSettings } from '@/app/actions/settingsActions';
import { verifyAdminSession } from '@/lib/auth';

describe('settingsActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const chain = {
      select: mocks.mockSelect,
      eq: mocks.mockEq,
      single: mocks.mockSingle,
      update: mocks.mockUpdate,
    };
    mocks.mockFrom.mockReturnValue(chain);
    mocks.mockSelect.mockReturnValue(chain);
    mocks.mockUpdate.mockReturnValue(chain);
    mocks.mockHeaders.mockResolvedValue({
      get: (name: string) => (name === 'x-real-ip' ? '203.0.113.9' : null),
    });
    mocks.mockRateLimit.mockReturnValue({ allowed: true, remaining: 29 });
  });

  describe('getAppSettings', () => {
    it('should return settings from DB', async () => {
      const mockData = { id: 'global', max_delivery_radius: 15, delivery_enabled: true };
      mocks.mockSelect.mockReturnValue({ eq: () => ({ single: () => Promise.resolve({ data: mockData, error: null }) }) });

      const result = await getAppSettings();
      expect(result.success).toBe(true);
      expect(result.data.max_delivery_radius).toBe(15);
    });

    it('should return error if table does not exist', async () => {
      mocks.mockSelect.mockReturnValue({ eq: () => ({ single: () => Promise.resolve({ data: null, error: { message: 'relation does not exist' } }) }) });

      const result = await getAppSettings();
      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it('BUG-002: rate-limits anonymous calls per trusted IP before touching the DB', async () => {
      mocks.mockSelect.mockReturnValue({ eq: () => ({ single: () => Promise.resolve({ data: { id: 'global', max_delivery_radius: 15, delivery_enabled: true }, error: null }) }) });
      // getClientIp trusts x-real-ip only on Vercel (BUG-008) — simulate that
      // so the key assertion proves the trusted-IP path.
      process.env.VERCEL = '1';
      try {
        const result = await getAppSettings();
        expect(mocks.mockRateLimit).toHaveBeenCalledWith('app_settings_203.0.113.9', expect.any(Number));
        expect(mocks.mockFrom).toHaveBeenCalledWith('app_settings');
        expect(result.success).toBe(true);
      } finally {
        delete process.env.VERCEL;
      }
    });

    it('BUG-002: rejects the (N+1)-th call inside the window (rate limit engages)', async () => {
      mocks.mockRateLimit.mockReturnValueOnce({ allowed: false, remaining: 0 });

      const result = await getAppSettings();
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/too many/i);
      expect(mocks.mockFrom).not.toHaveBeenCalled();
    });
  });

  describe('updateAppSettings', () => {
    // Tracer bullet: must reject unauthenticated requests
    it('should reject update without admin session', async () => {
      vi.mocked(verifyAdminSession).mockResolvedValue({ success: false, error: 'Unauthorized: admin session required' });
      const result = await updateAppSettings({ max_delivery_radius: 20 });
      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized: admin session required');
    });

    it('should update delivery radius with valid admin session', async () => {
      vi.mocked(verifyAdminSession).mockResolvedValue({ success: true });
      mocks.mockEq.mockReturnValue(Promise.resolve({ error: null }));
      const result = await updateAppSettings({ max_delivery_radius: 20 });
      expect(result.success).toBe(true);
    });

    it('should toggle delivery enabled', async () => {
      vi.mocked(verifyAdminSession).mockResolvedValue({ success: true });
      mocks.mockEq.mockReturnValue(Promise.resolve({ error: null }));
      const result = await updateAppSettings({ delivery_enabled: false });
      expect(result.success).toBe(true);
    });

    it('should return error on DB failure', async () => {
      vi.mocked(verifyAdminSession).mockResolvedValue({ success: true });
      mocks.mockEq.mockReturnValue(Promise.resolve({ error: { message: 'DB error' } }));
      const result = await updateAppSettings({ max_delivery_radius: 20 });
      expect(result.success).toBe(false);
      expect(result.error).toBe('DB error');
    });

    it('should set updated_at timestamp', async () => {
      vi.mocked(verifyAdminSession).mockResolvedValue({ success: true });
      mocks.mockEq.mockReturnValue(Promise.resolve({ error: null }));
      await updateAppSettings({ max_delivery_radius: 15 });
      const updateData = mocks.mockUpdate.mock.calls[0][0];
      expect(updateData.updated_at).toBeDefined();
    });

    it('rejects an out-of-range rating_display_threshold', async () => {
      vi.mocked(verifyAdminSession).mockResolvedValue({ success: true });
      const res = await updateAppSettings({ rating_display_threshold: 0 });
      expect(res.success).toBe(false);
    });

    // S2-02 retired the global delivery-fee ladder and rider payout fields.
    // The tenant rate is written by updateDeliveryRate in ownerActions (see
    // src/tests/unit/actions/ownerActions.deliveryRate.test.ts).
  });
});
