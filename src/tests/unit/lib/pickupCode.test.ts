import { describe, it, expect, vi, beforeEach } from 'vitest';
import { decryptPickupOtp } from '@/lib/pickupOtp';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
  },
}));

import { mintPickupCode, closePickupCode } from '@/lib/pickupCode';

describe('pickupCode library', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.PICKUP_OTP_SECRET = 'test_pickup_otp_secret_32_bytes_long!';
  });

  it('mints a 6-digit code with sealed hash and encryption, never plaintext', async () => {
    let upsertPayload: Record<string, unknown> | null = null;

    const mockEqCodeHash = vi.fn().mockResolvedValue({ count: 0, error: null });
    const mockIsClosedAt = vi.fn().mockReturnValue({ eq: mockEqCodeHash });
    const mockEqRestaurant = vi.fn().mockReturnValue({ is: mockIsClosedAt });
    const mockSelect = vi.fn().mockReturnValue({ eq: mockEqRestaurant });

    const mockUpsert = vi.fn().mockImplementation((payload: Record<string, unknown>) => {
      upsertPayload = payload;
      return Promise.resolve({ error: null });
    });

    mocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'order_pickup_codes') {
        return {
          select: mockSelect,
          upsert: mockUpsert,
        };
      }
      return {};
    });

    const res = await mintPickupCode('order-uuid-1', 'restaurant-uuid-1');
    expect(res.success).toBe(true);
    expect(upsertPayload).not.toBeNull();

    // Verify stored fields
    const payload = upsertPayload as unknown as {
      order_id: string;
      restaurant_id: string;
      code_hash: string;
      code_enc: string;
      [key: string]: unknown;
    };
    expect(payload.order_id).toBe('order-uuid-1');
    expect(payload.restaurant_id).toBe('restaurant-uuid-1');

    // Sealed encryption decrypts to a 6-digit string
    const decrypted = decryptPickupOtp(payload.code_enc);
    expect(decrypted).toMatch(/^\d{6}$/);

    // Hash is 64 hex characters and does not match plaintext code
    expect(payload.code_hash).toMatch(/^[0-9a-f]{64}$/i);
    expect(payload.code_hash).not.toBe(decrypted);

    // No plaintext code column exists
    expect(payload.code).toBeUndefined();
    expect(payload.otp_code).toBeUndefined();
    expect(payload.plaintext).toBeUndefined();
  });

  it('retries on hash collision and succeeds when collision clears', async () => {
    let attempts = 0;
    const mockEqCodeHash = vi.fn().mockImplementation(() => {
      attempts += 1;
      return Promise.resolve({ count: attempts === 1 ? 1 : 0, error: null });
    });
    const mockIsClosedAt = vi.fn().mockReturnValue({ eq: mockEqCodeHash });
    const mockEqRestaurant = vi.fn().mockReturnValue({ is: mockIsClosedAt });
    const mockSelect = vi.fn().mockReturnValue({ eq: mockEqRestaurant });
    const mockUpsert = vi.fn().mockResolvedValue({ error: null });

    mocks.mockFrom.mockReturnValue({
      select: mockSelect,
      upsert: mockUpsert,
    });

    const res = await mintPickupCode('order-uuid-2', 'restaurant-uuid-1');
    expect(res.success).toBe(true);
    expect(attempts).toBe(2);
    expect(mockUpsert).toHaveBeenCalledTimes(1);
  });

  it('gives up after 5 collisions', async () => {
    const mockEqCodeHash = vi.fn().mockResolvedValue({ count: 1, error: null });
    const mockIsClosedAt = vi.fn().mockReturnValue({ eq: mockEqCodeHash });
    const mockEqRestaurant = vi.fn().mockReturnValue({ is: mockIsClosedAt });
    const mockSelect = vi.fn().mockReturnValue({ eq: mockEqRestaurant });
    const mockUpsert = vi.fn().mockResolvedValue({ error: null });

    mocks.mockFrom.mockReturnValue({
      select: mockSelect,
      upsert: mockUpsert,
    });

    const res = await mintPickupCode('order-uuid-3', 'restaurant-uuid-1');
    expect(res.success).toBe(false);
    expect(res.error).toContain('Could not allocate a unique pickup code');
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it('closePickupCode updates closed_at, closed_reason, and closed_by on open code', async () => {
    let updatePayload: Record<string, unknown> | null = null;
    let eqFilter: { col: string; val: unknown } | null = null;
    let isFilter: { col: string; val: unknown } | null = null;

    const mockIs = vi.fn().mockImplementation((col: string, val: unknown) => {
      isFilter = { col, val };
      return Promise.resolve({ error: null });
    });
    const mockEq = vi.fn().mockImplementation((col: string, val: unknown) => {
      eqFilter = { col, val };
      return { is: mockIs };
    });
    const mockUpdate = vi.fn().mockImplementation((payload: Record<string, unknown>) => {
      updatePayload = payload;
      return { eq: mockEq };
    });

    mocks.mockFrom.mockReturnValue({ update: mockUpdate });

    await closePickupCode('order-uuid-4', 'cancelled', 'admin');

    expect(updatePayload).not.toBeNull();
    expect((updatePayload as Record<string, unknown>).closed_reason).toBe('cancelled');
    expect((updatePayload as Record<string, unknown>).closed_by).toBe('admin');
    expect((updatePayload as Record<string, unknown>).closed_at).toBeDefined();
    expect(eqFilter).toEqual({ col: 'order_id', val: 'order-uuid-4' });
    expect(isFilter).toEqual({ col: 'closed_at', val: null });
  });
});
