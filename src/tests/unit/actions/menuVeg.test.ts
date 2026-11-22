import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => {
  const single = vi.fn();
  const select = vi.fn(() => ({ single }));
  const insert = vi.fn(() => ({ select, single }));
  const eq = vi.fn(() => ({ select, single }));
  const update = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ insert, update, select }));
  return { from, insert, update, eq, select, single };
});

const auth = vi.hoisted(() => ({ verifyAdminSession: vi.fn() }));

const tenantMocks = vi.hoisted(() => ({
  mockRequireTenantId: vi.fn(),
  mockTenantDb: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.from } }));
vi.mock('@/lib/auth', () => ({ verifyAdminSession: auth.verifyAdminSession }));
vi.mock('@/lib/tenant', () => ({
  requireTenantId: tenantMocks.mockRequireTenantId,
  TenantResolutionError: class TenantResolutionError extends Error {},
}));
vi.mock('@/lib/tenantDb', () => ({ tenantDb: tenantMocks.mockTenantDb }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

import { addMenuItem, updateMenuItem } from '@/app/actions/adminActions';

beforeEach(() => {
  vi.clearAllMocks();
  auth.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
  mocks.single.mockResolvedValue({ data: { id: 'd1', name: 'Paneer' }, error: null });
  tenantMocks.mockRequireTenantId.mockResolvedValue('tenant-a');
  tenantMocks.mockTenantDb.mockImplementation((_tenantId: string) => ({
    select: (table: string, columns = '*') => mocks.from(table).select(columns),
    insert: (table: string, rows: unknown) => mocks.from(table).insert(rows),
    update: (table: string, patch: unknown) => mocks.from(table).update(patch),
    upsert: (table: string, rows: unknown, onConflict: string) =>
      mocks.from(table).upsert(rows, { onConflict }),
    delete: (table: string) => mocks.from(table).delete(),
  }));
});

describe('addMenuItem is_veg', () => {
  it('inserts is_veg:false when the admin marks a dish non-veg', async () => {
    await addMenuItem({
      name: 'Chicken Tikka', price: 300, category: 'Starters',
      is_available: true, is_veg: false,
    });
    const payload = mocks.insert.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.is_veg).toBe(false);
    expect(tenantMocks.mockTenantDb).toHaveBeenCalledWith('tenant-a');
  });

  it('defaults to is_veg:true when not provided', async () => {
    await addMenuItem({ name: 'Roti', price: 20, category: 'Breads', is_available: true });
    const payload = mocks.insert.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.is_veg).toBe(true);
  });
});

describe('updateMenuItem is_veg', () => {
  it('adds an is_veg branch to the update allow-list', async () => {
    await updateMenuItem('11111111-1111-4111-8111-111111111111', { is_veg: false });
    const payload = mocks.update.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.is_veg).toBe(false);
  });

  it('rejects a non-boolean is_veg', async () => {
    const res = await updateMenuItem('11111111-1111-4111-8111-111111111111', {
      is_veg: 'yes' as unknown as boolean,
    });
    expect(res.success).toBe(false);
  });
});
