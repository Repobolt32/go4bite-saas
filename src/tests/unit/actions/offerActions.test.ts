import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockSelect: vi.fn(),
  mockEq: vi.fn(),
  mockNeq: vi.fn(),
  mockInsert: vi.fn(),
  mockUpdate: vi.fn(),
  mockDelete: vi.fn(),
  mockOrder: vi.fn(),
  mockSingle: vi.fn(),
  mockMaybeSingle: vi.fn(),
  mockFrom: vi.fn(),
  mockVerifyAdminSession: vi.fn(),
  mockRequireTenantId: vi.fn(),
  mockRevalidatePath: vi.fn(),
}));

const TENANT_ID = 'tenant-a';

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.mockVerifyAdminSession,
}));

vi.mock('@/lib/tenant', () => ({
  requireTenantId: mocks.mockRequireTenantId,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
  },
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.mockRevalidatePath,
}));

import {
  getActiveOffers,
  getAllOffers,
  createOffer,
  updateOffer,
  toggleOffer,
  deleteOffer,
} from '@/app/actions/offerActions';

describe('offerActions', () => {
  let chain: Record<string, unknown>;

  // tenantDb applies `.eq('restaurant_id', …)` before the action's own filter,
  // so the first eq call returns the chain and the second resolves the result.
  function queueEqResult(result: { data: unknown; error: unknown }) {
    mocks.mockEq.mockReturnValueOnce(chain).mockResolvedValueOnce(result);
  }

  beforeEach(() => {
    mocks.mockSelect.mockReset();
    mocks.mockSingle.mockReset();
    mocks.mockEq.mockReset();
    mocks.mockNeq.mockReset();
    mocks.mockInsert.mockReset();
    mocks.mockUpdate.mockReset();
    mocks.mockDelete.mockReset();
    mocks.mockOrder.mockReset();
    mocks.mockVerifyAdminSession.mockReset();
    mocks.mockRequireTenantId.mockReset();
    mocks.mockRevalidatePath.mockReset();

    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    mocks.mockRequireTenantId.mockResolvedValue(TENANT_ID);

    chain = {
      select: mocks.mockSelect,
      eq: mocks.mockEq,
      neq: mocks.mockNeq,
      insert: mocks.mockInsert,
      update: mocks.mockUpdate,
      delete: mocks.mockDelete,
      order: mocks.mockOrder,
      single: mocks.mockSingle,
      maybeSingle: mocks.mockMaybeSingle,
    };

    mocks.mockFrom.mockReturnValue(chain);
    mocks.mockSelect.mockReturnValue(chain);
    mocks.mockEq.mockReturnValue(chain);
    mocks.mockNeq.mockReturnValue(chain);
    mocks.mockInsert.mockReturnValue(chain);
    mocks.mockUpdate.mockReturnValue(chain);
    mocks.mockDelete.mockReturnValue(chain);
    mocks.mockOrder.mockReturnValue(chain);
  });

  describe('getActiveOffers', () => {
    it('should return active offers within time window', async () => {
      const mockOffers = [
        { id: 'offer-1', type: 'discount_percent', config: { percent: 10 }, active: true, start_time: null, end_time: null },
      ];
      queueEqResult({ data: mockOffers, error: null });

      const result = await getActiveOffers();
      expect(result.success).toBe(true);
      expect(result.data).toEqual(mockOffers);
      expect(mocks.mockRequireTenantId).toHaveBeenCalled();
      expect(mocks.mockEq).toHaveBeenCalledWith('restaurant_id', TENANT_ID);
      expect(mocks.mockEq).toHaveBeenCalledWith('active', true);
    });

    it('should return empty array when no active offers', async () => {
      queueEqResult({ data: [], error: null });

      const result = await getActiveOffers();
      expect(result.success).toBe(true);
      expect(result.data).toEqual([]);
    });

    it('should handle database error', async () => {
      queueEqResult({ data: null, error: { message: 'db error' } });

      const result = await getActiveOffers();
      expect(result.success).toBe(false);
      expect(result.error).toBe('db error');
    });

    it('should filter offers based on start_time and end_time correctly', async () => {
      const now = new Date();
      const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000).toISOString();
      const oneHourHence = new Date(now.getTime() + 60 * 60 * 1000).toISOString();
      
      const mockOffers = [
        // Valid active offer
        { id: 'offer-active', type: 'discount_percent', config: { percent: 10 }, active: true, start_time: oneHourAgo, end_time: oneHourHence },
        // Future offer (not yet active)
        { id: 'offer-future', type: 'discount_percent', config: { percent: 10 }, active: true, start_time: oneHourHence, end_time: null },
        // Expired offer
        { id: 'offer-expired', type: 'discount_percent', config: { percent: 10 }, active: true, start_time: null, end_time: oneHourAgo },
      ];
      queueEqResult({ data: mockOffers, error: null });

      const result = await getActiveOffers();
      expect(result.success).toBe(true);
      expect(result.data).toEqual([
        { id: 'offer-active', type: 'discount_percent', config: { percent: 10 }, active: true, start_time: oneHourAgo, end_time: oneHourHence }
      ]);
    });
  });

  describe('getAllOffers', () => {
    it('should return all offers for admin', async () => {
      const mockOffers = [
        { id: 'offer-1', type: 'discount_percent', active: true },
        { id: 'offer-2', type: 'free_delivery', active: false },
      ];
      mocks.mockOrder.mockResolvedValueOnce({ data: mockOffers, error: null });

      const result = await getAllOffers();
      expect(result.success).toBe(true);
      expect(result.data).toEqual(mockOffers);
      expect(mocks.mockEq).toHaveBeenCalledWith('restaurant_id', TENANT_ID);
    });

    it('should reject unauthorized user', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

      const result = await getAllOffers();
      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
    });
  });

  describe('createOffer', () => {
    it('should create a new offer', async () => {
      const input = {
        type: 'discount_percent' as const,
        config: { percent: 10, max_amount: 100 },
        active: true,
      };
      const mockCreated = { id: 'new-offer', ...input, label: '10% off', created_at: '2026-06-08T00:00:00Z' };
      mocks.mockSingle.mockResolvedValueOnce({ data: mockCreated, error: null });

      const result = await createOffer(input);
      expect(result.success).toBe(true);
      expect(result.data).toEqual(mockCreated);
      expect(mocks.mockRevalidatePath).toHaveBeenCalledWith('/admin/offers');
      expect(mocks.mockEq).toHaveBeenCalledWith('restaurant_id', TENANT_ID);
      const inserted = mocks.mockInsert.mock.calls[0][0] as Array<Record<string, unknown>>;
      expect(inserted[0]).toMatchObject({ restaurant_id: TENANT_ID, type: 'discount_percent' });
    });

    it('should reject unauthorized user', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

      const result = await createOffer({ type: 'discount_percent', config: { percent: 10 }, active: true });
      expect(result.success).toBe(false);
    });

    it('should handle database error on insert', async () => {
      mocks.mockSingle.mockResolvedValueOnce({ data: null, error: { message: 'insert failed' } });

      const result = await createOffer({ type: 'discount_percent', config: { percent: 10 }, active: true });
      expect(result.success).toBe(false);
      expect(result.error).toBe('insert failed');
    });

    it('BUG-029: maps 23505 from insert to friendly duplicate message (race)', async () => {
      mocks.mockSingle.mockResolvedValueOnce({
        data: null,
        error: { code: '23505', message: 'duplicate key value violates unique constraint "offers_one_active_per_type_key"', details: null, hint: null },
      });

      const result = await createOffer({ type: 'discount_percent', config: { percent: 10 }, active: true });
      expect(result.success).toBe(false);
      expect(result.error).toBe('An active offer of type discount_percent already exists. Disable it first.');
    });
  });

  describe('updateOffer', () => {
    it('should update an offer', async () => {
      const validId = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
      const mockUpdated = { id: validId, type: 'discount_percent', config: { percent: 20 }, active: true };
      mocks.mockSingle
        .mockResolvedValueOnce({ data: { type: 'discount_percent', config: { percent: 10 }, active: true }, error: null }) // SELECT existing lookup
        .mockResolvedValueOnce({ data: mockUpdated, error: null }); // UPDATE result

      const result = await updateOffer(validId, { config: { percent: 20 } });
      expect(result.success).toBe(true);
      expect(result.data).toEqual(mockUpdated);
      expect(mocks.mockEq).toHaveBeenCalledWith('restaurant_id', TENANT_ID);
      const updateArg = mocks.mockUpdate.mock.calls[0][0] as Record<string, unknown>;
      expect(updateArg).not.toHaveProperty('restaurant_id');
    });

    it('should reject invalid UUID', async () => {
      const result = await updateOffer('not-a-uuid', { active: false });
      expect(result.success).toBe(false);
      expect(result.error).toContain('Invalid');
    });

    it('should reject unauthorized user', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      const validId = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';

      const result = await updateOffer(validId, { active: false });
      expect(result.success).toBe(false);
    });

    it('BUG-029: maps 23505 from update to friendly duplicate message (race)', async () => {
      const validId = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
      mocks.mockSingle
        .mockResolvedValueOnce({ data: { type: 'discount_percent', config: { percent: 10 }, active: false }, error: null }) // SELECT existing lookup
        .mockResolvedValueOnce({
          data: null,
          error: { code: '23505', message: 'duplicate key value violates unique constraint "offers_one_active_per_type_key"', details: null, hint: null },
        }); // UPDATE result
      mocks.mockNeq.mockResolvedValueOnce({ data: [], error: null }); // overlapping check (clean pre-check)

      const result = await updateOffer(validId, { active: true });
      expect(result.success).toBe(false);
      expect(result.error).toBe('An active offer of type discount_percent already exists. Disable it first.');
    });
  });

  describe('toggleOffer', () => {
    it('should toggle offer active status to true when no overlaps exist', async () => {
      const validId = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
      const mockToggled = { id: validId, active: true };
      
      mocks.mockSingle
        .mockResolvedValueOnce({ data: { type: 'discount_percent' }, error: null }) // SELECT type
        .mockResolvedValueOnce({ data: mockToggled, error: null }); // UPDATE result

      mocks.mockNeq.mockResolvedValueOnce({ data: [], error: null }); // overlapping check

      const result = await toggleOffer(validId, true);
      expect(result.success).toBe(true);
      expect(result.data).toEqual(mockToggled);
      expect(mocks.mockEq).toHaveBeenCalledWith('restaurant_id', TENANT_ID);
    });

    it('should reject activation if an overlapping active offer already exists', async () => {
      const validId = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
      
      mocks.mockSingle.mockResolvedValueOnce({ data: { type: 'discount_percent' }, error: null }); // SELECT type
      mocks.mockNeq.mockResolvedValueOnce({ data: [{ id: 'other-offer' }], error: null }); // overlapping check (found one!)

      const result = await toggleOffer(validId, true);
      expect(result.success).toBe(false);
      expect(result.error).toContain('already exists');
    });

    it('should toggle active status to false without checking for overlaps', async () => {
      const validId = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
      const mockToggled = { id: validId, active: false };
      
      mocks.mockSingle.mockResolvedValueOnce({ data: mockToggled, error: null }); // UPDATE result (directly, no select type mock needed because active is false)

      const result = await toggleOffer(validId, false);
      expect(result.success).toBe(true);
      expect(result.data).toEqual(mockToggled);
    });

    it('should reject unauthorized user', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      const validId = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';

      const result = await toggleOffer(validId, true);
      expect(result.success).toBe(false);
    });

    it('BUG-042: maps 23505 on activation to the friendly overlap message', async () => {
      const validId = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
      mocks.mockSingle
        .mockResolvedValueOnce({ data: { type: 'discount_percent' }, error: null }) // SELECT type
        .mockResolvedValueOnce({
          data: null,
          error: { code: '23505', message: 'duplicate key value violates unique constraint "offers_one_active_per_type_key"' },
        }); // UPDATE loses a concurrent-enable race
      mocks.mockNeq.mockResolvedValueOnce({ data: [], error: null }); // overlap pre-check passes

      const result = await toggleOffer(validId, true);
      expect(result.success).toBe(false);
      expect(result.error).toBe('An active offer of type discount_percent already exists. Disable it first.');
    });
  });

  describe('deleteOffer', () => {
    it('should delete an offer', async () => {
      const validId = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
      mocks.mockSingle.mockResolvedValueOnce({ data: null, error: null });

      const result = await deleteOffer(validId);
      expect(result.success).toBe(true);
      expect(mocks.mockDelete).toHaveBeenCalled();
      expect(mocks.mockEq).toHaveBeenCalledWith('restaurant_id', TENANT_ID);
      expect(mocks.mockEq).toHaveBeenCalledWith('id', validId);
    });

    it('should reject invalid UUID', async () => {
      const result = await deleteOffer('bad-id');
      expect(result.success).toBe(false);
    });

    it('should reject unauthorized user', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      const validId = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';

      const result = await deleteOffer(validId);
      expect(result.success).toBe(false);
    });
  });
});

describe('offerActions.updateOffer label regen (BUG-029)', () => {
  const validId = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';

  beforeEach(() => {
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    mocks.mockRequireTenantId.mockResolvedValue(TENANT_ID);
    const chain = {
      select: mocks.mockSelect,
      eq: mocks.mockEq,
      neq: mocks.mockNeq,
      insert: mocks.mockInsert,
      update: mocks.mockUpdate,
      delete: mocks.mockDelete,
      order: mocks.mockOrder,
      single: mocks.mockSingle,
      maybeSingle: mocks.mockMaybeSingle,
    };
    mocks.mockFrom.mockReturnValue(chain);
    mocks.mockSelect.mockReturnValue(chain);
    mocks.mockEq.mockReturnValue(chain);
    mocks.mockNeq.mockReturnValue(chain);
    mocks.mockInsert.mockReturnValue(chain);
    mocks.mockUpdate.mockReturnValue(chain);
    mocks.mockDelete.mockReturnValue(chain);
    mocks.mockOrder.mockReturnValue(chain);
  });

  it('regenerates label from FINAL (type, config) when only config changes', async () => {
    const existing = { type: 'discount_percent', config: { percent: 10, max_amount: 100 }, active: true };
    mocks.mockSingle
      .mockResolvedValueOnce({ data: existing, error: null })
      .mockResolvedValueOnce({ data: { id: validId }, error: null });

    const result = await updateOffer(validId, { config: { percent: 20, max_amount: 200 } });

    expect(result.success).toBe(true);
    expect(mocks.mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        label: '20% off (capped at ₹200)',
      })
    );
  });

  it('regenerates label when only type changes', async () => {
    const existing = { type: 'discount_percent', config: { percent: 10 }, active: false };
    mocks.mockSingle
      .mockResolvedValueOnce({ data: existing, error: null })
      .mockResolvedValueOnce({ data: { id: validId }, error: null });

    const result = await updateOffer(validId, { type: 'free_delivery', config: { threshold: 200 } });

    expect(result.success).toBe(true);
    expect(mocks.mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        label: 'Free delivery on ₹200+',
      })
    );
  });

  it('explicit label override still wins over regen', async () => {
    const existing = { type: 'discount_percent', config: { percent: 10 }, active: false };
    mocks.mockSingle
      .mockResolvedValueOnce({ data: existing, error: null })
      .mockResolvedValueOnce({ data: { id: validId }, error: null });

    const result = await updateOffer(validId, { config: { percent: 20 }, label: 'Custom name' });

    expect(result.success).toBe(true);
    expect(mocks.mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ label: 'Custom name' })
    );
  });

  it('does not touch label when neither config nor type changes', async () => {
    const existing = { type: 'discount_percent', config: { percent: 10 }, active: false };
    mocks.mockSingle
      .mockResolvedValueOnce({ data: existing, error: null })
      .mockResolvedValueOnce({ data: { id: validId }, error: null });

    const result = await updateOffer(validId, { active: true });

    expect(result.success).toBe(true);
    const updateArg = mocks.mockUpdate.mock.calls[0][0] as Record<string, unknown>;
    expect(updateArg).not.toHaveProperty('label');
  });
});
