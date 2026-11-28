import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockSelect: vi.fn(),
  mockInsert: vi.fn(),
  mockUpsert: vi.fn(),
  mockUpdate: vi.fn(),
  mockDelete: vi.fn(),
  mockEq: vi.fn(),
  mockMaybeSingle: vi.fn(),
  mockRpc: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
    rpc: mocks.mockRpc,
  },
}));

import { tenantDb, TENANT_TABLES } from '@/lib/tenantDb';
import type { TenantTable } from '@/lib/tenantDb';

const TENANT = '11111111-1111-4111-8111-111111111111';

describe('tenantDb', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const chain = {
      select: mocks.mockSelect,
      insert: mocks.mockInsert,
      upsert: mocks.mockUpsert,
      update: mocks.mockUpdate,
      delete: mocks.mockDelete,
      eq: mocks.mockEq,
      maybeSingle: mocks.mockMaybeSingle,
    };
    mocks.mockFrom.mockReturnValue(chain);
    mocks.mockSelect.mockReturnValue(chain);
    mocks.mockInsert.mockReturnValue(chain);
    mocks.mockUpsert.mockReturnValue(chain);
    mocks.mockUpdate.mockReturnValue(chain);
    mocks.mockDelete.mockReturnValue(chain);
    mocks.mockEq.mockReturnValue(chain);
    mocks.mockMaybeSingle.mockResolvedValue({ data: null, error: null });
  });

  it('scopes selects to the tenant', () => {
    tenantDb(TENANT).select('categories', 'id, name');
    expect(mocks.mockFrom).toHaveBeenCalledWith('categories');
    expect(mocks.mockSelect).toHaveBeenCalledWith('id, name');
    expect(mocks.mockEq).toHaveBeenCalledWith('restaurant_id', TENANT);
  });

  it('scopes deletes to the tenant', () => {
    tenantDb(TENANT).delete('menu_items');
    expect(mocks.mockFrom).toHaveBeenCalledWith('menu_items');
    expect(mocks.mockEq).toHaveBeenCalledWith('restaurant_id', TENANT);
  });

  it('injects restaurant_id on insert', () => {
    tenantDb(TENANT).insert('categories', { name: 'Starters' });
    expect(mocks.mockInsert).toHaveBeenCalledWith([{ name: 'Starters', restaurant_id: TENANT }]);
  });

  it('rejects inserting a row owned by another tenant', () => {
    expect(() =>
      tenantDb(TENANT).insert('categories', { name: 'Starters', restaurant_id: 'other' })
    ).toThrow('refusing to insert');
  });

  it('injects restaurant_id on upsert and passes the conflict target', () => {
    tenantDb(TENANT).upsert('categories', { name: 'Starters' }, 'id');
    expect(mocks.mockUpsert).toHaveBeenCalledWith(
      [{ name: 'Starters', restaurant_id: TENANT }],
      { onConflict: 'id' }
    );
  });

  it('rejects upserting a row owned by another tenant', () => {
    expect(() =>
      tenantDb(TENANT).upsert('categories', { name: 'Starters', restaurant_id: 'other' }, 'id')
    ).toThrow('refusing to upsert');
  });

  it('scopes updates and rejects moving rows between tenants', () => {
    const db = tenantDb(TENANT);
    db.update('categories', { is_active: false });
    expect(mocks.mockUpdate).toHaveBeenCalledWith({ is_active: false });
    expect(mocks.mockEq).toHaveBeenCalledWith('restaurant_id', TENANT);

    expect(() => db.update('categories', { restaurant_id: 'other' })).toThrow('refusing to move');
  });

  it('rejects tables outside the tenant set', () => {
    const db = tenantDb(TENANT);
    expect(() => db.select('app_settings' as unknown as TenantTable)).toThrow('not tenant-scoped');
  });

  it('injects p_restaurant_id into tenant RPC calls', async () => {
    mocks.mockRpc.mockResolvedValue({ data: 'order-id', error: null });
    const args = { p_order: {}, p_items: [] };
    await expect(tenantDb(TENANT).rpc('create_order_with_items', args)).resolves.toEqual({
      data: 'order-id',
      error: null,
    });
    expect(mocks.mockRpc).toHaveBeenCalledWith('create_order_with_items', {
      ...args,
      p_restaurant_id: TENANT,
    });
  });

  it('rejects rpc calls outside the tenant allowlist', async () => {
    await expect(tenantDb(TENANT).rpc('not_a_tenant_rpc')).rejects.toThrow('not tenant-scoped');
  });

  it('accepts the rider tables in the tenant set', () => {
    const db = tenantDb(TENANT);
    for (const table of [
      'rider_memberships',
      'rider_join_codes',
      'rider_settlements',
      'rider_locations',
    ] as const) {
      db.select(table);
      expect(mocks.mockFrom).toHaveBeenLastCalledWith(table);
      expect(mocks.mockEq).toHaveBeenLastCalledWith('restaurant_id', TENANT);
    }
  });

  it('injects p_restaurant_id into every rider RPC', async () => {
    mocks.mockRpc.mockResolvedValue({ data: null, error: null });
    const db = tenantDb(TENANT);
    const rpcs = [
      'deliver_order',
      'record_rider_location',
      'settle_rider_week',
      'join_batch',
      'join_batch_held_pair',
      'redeem_rider_join_code',
      'disconnect_rider_membership',
    ] as const;
    for (const name of rpcs) {
      await db.rpc(name, { p_rider_id: 'rider-1' });
      expect(mocks.mockRpc).toHaveBeenLastCalledWith(name, {
        p_rider_id: 'rider-1',
        p_restaurant_id: TENANT,
      });
    }
  });

  it('overwrites a caller-supplied p_restaurant_id with the resolved tenant', async () => {
    mocks.mockRpc.mockResolvedValue({ data: null, error: null });
    await tenantDb(TENANT).rpc('settle_rider_week', { p_restaurant_id: 'other' });
    expect(mocks.mockRpc).toHaveBeenCalledWith('settle_rider_week', {
      p_restaurant_id: TENANT,
    });
  });

  it('preserves numeric RPC returns through the generic', async () => {
    mocks.mockRpc.mockResolvedValue({ data: 10, error: null });
    await expect(tenantDb(TENANT).rpc<number>('settle_rider_week')).resolves.toEqual({
      data: 10,
      error: null,
    });
  });

  it('rejects an empty tenant id', () => {
    expect(() => tenantDb('')).toThrow('tenantId is required');
  });

  it('exposes the catalog and order-graph tenant table sets', () => {
    expect(TENANT_TABLES.has('menu_items')).toBe(true);
    expect(TENANT_TABLES.has('restaurant_settings_v2')).toBe(true);
    expect(TENANT_TABLES.has('orders')).toBe(true);
    expect(TENANT_TABLES.has('order_items')).toBe(true);
    expect(TENANT_TABLES.has('customers')).toBe(true);
  });
});
