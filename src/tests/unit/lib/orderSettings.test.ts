import { describe, it, expect, vi, beforeEach } from 'vitest';

const db = vi.hoisted(() => ({ from: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: db.from },
}));

import { loadCancellationFee } from '@/lib/orderSettings';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';

describe('loadCancellationFee (fail-open)', () => {
  beforeEach(() => db.from.mockReset());

  it('returns the configured fee for the tenant from restaurant_settings_v2', async () => {
    const eq = vi.fn().mockReturnThis();
    db.from.mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq,
      maybeSingle: vi.fn().mockResolvedValue({ data: { cancellation_fee: 30 }, error: null }),
    });
    await expect(loadCancellationFee(TENANT_ID)).resolves.toBe(30);
    expect(db.from).toHaveBeenCalledWith('restaurant_settings_v2');
    expect(eq).toHaveBeenCalledWith('restaurant_id', TENANT_ID);
  });

  it('returns 0 without querying when restaurantId is missing', async () => {
    await expect(loadCancellationFee(null)).resolves.toBe(0);
    await expect(loadCancellationFee(undefined)).resolves.toBe(0);
    await expect(loadCancellationFee('')).resolves.toBe(0);
    expect(db.from).not.toHaveBeenCalled();
  });

  it('returns 0 (env default) when the row is missing', async () => {
    db.from.mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
    });
    await expect(loadCancellationFee(TENANT_ID)).resolves.toBe(0);
  });

  it('returns 0 on a DB error (fail-open)', async () => {
    db.from.mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: { message: 'boom' } }),
    });
    await expect(loadCancellationFee(TENANT_ID)).resolves.toBe(0);
  });

  it('returns 0 when the chain throws', async () => {
    db.from.mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockRejectedValue(new Error('chain missing')),
    });
    await expect(loadCancellationFee(TENANT_ID)).resolves.toBe(0);
  });

  it('falls back to 0 when DB value is negative or non-numeric', async () => {
    db.from.mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: { cancellation_fee: -10 }, error: null }),
    });
    await expect(loadCancellationFee(TENANT_ID)).resolves.toBe(0);

    db.from.mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: { cancellation_fee: 'bad' }, error: null }),
    });
    await expect(loadCancellationFee(TENANT_ID)).resolves.toBe(0);
  });
});

