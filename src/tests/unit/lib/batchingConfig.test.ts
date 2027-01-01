import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockTenantDb: vi.fn(),
  mockSelect: vi.fn(),
  mockMaybeSingle: vi.fn(),
  mockAdminFrom: vi.fn(),
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: mocks.mockTenantDb,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.mockAdminFrom },
}));

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), log: vi.fn() },
}));

import { batchingEnabledFromRow, isAutomaticBatchingEnabled } from '@/lib/batchingConfig';

function programRow(result: { data: unknown; error: unknown }) {
  mocks.mockMaybeSingle.mockResolvedValue(result);
}

describe('batching config', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockTenantDb.mockReturnValue({ select: mocks.mockSelect });
    mocks.mockSelect.mockReturnValue({ maybeSingle: mocks.mockMaybeSingle });
  });

  it('treats a stored true value as enabled', () => {
    expect(batchingEnabledFromRow({ batching_enabled: true })).toBe(true);
  });

  it('treats a stored false value as disabled', () => {
    expect(batchingEnabledFromRow({ batching_enabled: false })).toBe(false);
  });

  it('treats missing rows and null/non-boolean flags as enabled', () => {
    expect(batchingEnabledFromRow(null)).toBe(true);
    expect(batchingEnabledFromRow(undefined)).toBe(true);
    expect(batchingEnabledFromRow({})).toBe(true);
    expect(batchingEnabledFromRow({ batching_enabled: null })).toBe(true);
    expect(batchingEnabledFromRow({ batching_enabled: 'false' })).toBe(true);
  });

  it('reads the switch fresh from the tenant restaurant_settings_v2 row via tenantDb(tenantId)', async () => {
    programRow({ data: { batching_enabled: false }, error: null });

    await expect(isAutomaticBatchingEnabled('tenant-a')).resolves.toBe(false);

    expect(mocks.mockTenantDb).toHaveBeenCalledWith('tenant-a');
    expect(mocks.mockSelect).toHaveBeenCalledWith('restaurant_settings_v2', 'batching_enabled');
    expect(mocks.mockAdminFrom).not.toHaveBeenCalled();
  });

  it('re-reads on every call (no module cache): tenant A off stays off while tenant B is on', async () => {
    mocks.mockMaybeSingle
      .mockResolvedValueOnce({ data: { batching_enabled: false }, error: null })
      .mockResolvedValueOnce({ data: { batching_enabled: true }, error: null })
      .mockResolvedValueOnce({ data: { batching_enabled: true }, error: null });

    await expect(isAutomaticBatchingEnabled('tenant-a')).resolves.toBe(false);
    await expect(isAutomaticBatchingEnabled('tenant-b')).resolves.toBe(true);
    // Same tenant re-read reflects a saved change on the next poll.
    await expect(isAutomaticBatchingEnabled('tenant-a')).resolves.toBe(true);
    expect(mocks.mockMaybeSingle).toHaveBeenCalledTimes(3);
    expect(mocks.mockTenantDb).toHaveBeenNthCalledWith(1, 'tenant-a');
    expect(mocks.mockTenantDb).toHaveBeenNthCalledWith(2, 'tenant-b');
    expect(mocks.mockTenantDb).toHaveBeenNthCalledWith(3, 'tenant-a');
  });

  it('returns enabled when the tenant settings row is missing, the flag is null, or the read fails', async () => {
    programRow({ data: null, error: null });
    await expect(isAutomaticBatchingEnabled('tenant-a')).resolves.toBe(true);

    programRow({ data: { batching_enabled: null }, error: null });
    await expect(isAutomaticBatchingEnabled('tenant-a')).resolves.toBe(true);

    programRow({ data: null, error: { message: 'db unavailable' } });
    await expect(isAutomaticBatchingEnabled('tenant-a')).resolves.toBe(true);

    mocks.mockMaybeSingle.mockRejectedValueOnce(new Error('network'));
    await expect(isAutomaticBatchingEnabled('tenant-a')).resolves.toBe(true);
  });

  it('returns enabled without querying when no tenant id is supplied', async () => {
    await expect(isAutomaticBatchingEnabled(null)).resolves.toBe(true);
    await expect(isAutomaticBatchingEnabled(undefined)).resolves.toBe(true);
    await expect(isAutomaticBatchingEnabled('')).resolves.toBe(true);
    expect(mocks.mockTenantDb).not.toHaveBeenCalled();
    expect(mocks.mockAdminFrom).not.toHaveBeenCalled();
  });
});
