import { describe, it, expect, vi, beforeEach } from 'vitest';

const db = vi.hoisted(() => ({ from: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: db.from },
}));

import { loadCancellationPolicy } from '@/lib/orderSettings';
import { DEFAULT_CANCELLATION_POLICY } from '@/lib/cancellation';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';

function stubRow(row: unknown, error: unknown = null) {
  const eq = vi.fn().mockReturnThis();
  db.from.mockReturnValue({
    select: vi.fn().mockReturnThis(),
    eq,
    maybeSingle: vi.fn().mockResolvedValue({ data: row, error }),
  });
  return eq;
}

describe('loadCancellationPolicy (fail-open)', () => {
  beforeEach(() => db.from.mockReset());

  it('returns the configured percentage policy for the tenant', async () => {
    const eq = stubRow({ cancellation_fee_type: 'percentage', cancellation_fee: 25 });
    await expect(loadCancellationPolicy(TENANT_ID)).resolves.toEqual({
      type: 'percentage',
      value: 25,
    });
    expect(db.from).toHaveBeenCalledWith('restaurant_settings_v2');
    expect(eq).toHaveBeenCalledWith('restaurant_id', TENANT_ID);
  });

  it('returns the configured flat policy for the tenant', async () => {
    stubRow({ cancellation_fee_type: 'flat', cancellation_fee: 30 });
    await expect(loadCancellationPolicy(TENANT_ID)).resolves.toEqual({ type: 'flat', value: 30 });
  });

  it('accepts numeric strings from PostgREST', async () => {
    stubRow({ cancellation_fee_type: 'percentage', cancellation_fee: '12.5' });
    await expect(loadCancellationPolicy(TENANT_ID)).resolves.toEqual({
      type: 'percentage',
      value: 12.5,
    });
  });

  it('defaults to percentage 40 without querying when restaurantId is missing', async () => {
    await expect(loadCancellationPolicy(null)).resolves.toEqual(DEFAULT_CANCELLATION_POLICY);
    await expect(loadCancellationPolicy(undefined)).resolves.toEqual(DEFAULT_CANCELLATION_POLICY);
    await expect(loadCancellationPolicy('')).resolves.toEqual(DEFAULT_CANCELLATION_POLICY);
    expect(db.from).not.toHaveBeenCalled();
  });

  it('defaults to percentage 40 when the row is missing', async () => {
    stubRow(null);
    await expect(loadCancellationPolicy(TENANT_ID)).resolves.toEqual(DEFAULT_CANCELLATION_POLICY);
  });

  it('defaults to percentage 40 on a DB error', async () => {
    stubRow(null, { message: 'boom' });
    await expect(loadCancellationPolicy(TENANT_ID)).resolves.toEqual(DEFAULT_CANCELLATION_POLICY);
  });

  it('defaults to percentage 40 when the chain throws', async () => {
    db.from.mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockRejectedValue(new Error('chain missing')),
    });
    await expect(loadCancellationPolicy(TENANT_ID)).resolves.toEqual(DEFAULT_CANCELLATION_POLICY);
  });

  it('defaults to percentage 40 for an unknown type', async () => {
    stubRow({ cancellation_fee_type: 'bogus', cancellation_fee: 30 });
    await expect(loadCancellationPolicy(TENANT_ID)).resolves.toEqual(DEFAULT_CANCELLATION_POLICY);
  });

  it('defaults to percentage 40 for a missing type (legacy row)', async () => {
    stubRow({ cancellation_fee: 30 });
    await expect(loadCancellationPolicy(TENANT_ID)).resolves.toEqual(DEFAULT_CANCELLATION_POLICY);
  });

  it('defaults to percentage 40 when the stored fee value is NULL', async () => {
    stubRow({ cancellation_fee_type: 'flat', cancellation_fee: null });
    await expect(loadCancellationPolicy(TENANT_ID)).resolves.toEqual(DEFAULT_CANCELLATION_POLICY);
  });

  it('defaults to percentage 40 for a negative or non-numeric value', async () => {
    stubRow({ cancellation_fee_type: 'flat', cancellation_fee: -10 });
    await expect(loadCancellationPolicy(TENANT_ID)).resolves.toEqual(DEFAULT_CANCELLATION_POLICY);

    stubRow({ cancellation_fee_type: 'flat', cancellation_fee: 'bad' });
    await expect(loadCancellationPolicy(TENANT_ID)).resolves.toEqual(DEFAULT_CANCELLATION_POLICY);
  });
});
