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

  it('scopes order-graph reads and writes to the tenant', () => {
    for (const table of ['orders', 'order_items', 'payments', 'customers'] as const) {
      vi.clearAllMocks();
      tenantDb(TENANT).select(table);
      expect(mocks.mockFrom).toHaveBeenCalledWith(table);
      expect(mocks.mockEq).toHaveBeenCalledWith('restaurant_id', TENANT);
    }

    vi.clearAllMocks();
    tenantDb(TENANT).update('orders', { order_status: 'preparing' });
    expect(mocks.mockUpdate).toHaveBeenCalledWith({ order_status: 'preparing' });
    expect(mocks.mockEq).toHaveBeenCalledWith('restaurant_id', TENANT);

    vi.clearAllMocks();
    tenantDb(TENANT).delete('order_items');
    expect(mocks.mockFrom).toHaveBeenCalledWith('order_items');
    expect(mocks.mockEq).toHaveBeenCalledWith('restaurant_id', TENANT);
  });

  it('rejects inserting an order-graph row owned by another tenant', () => {
    expect(() =>
      tenantDb(TENANT).insert('order_items', {
        order_id: '22222222-2222-4222-8222-222222222222',
        price_at_order: 10,
        quantity: 1,
        restaurant_id: 'other',
      })
    ).toThrow('refusing to insert');
  });

  it('rejects tables outside the tenant set', () => {
    const db = tenantDb(TENANT);
    expect(() => db.select('riders' as unknown as TenantTable)).toThrow('not tenant-scoped');
    expect(() => db.select('restaurant_payment_settings' as unknown as TenantTable)).toThrow(
      'not tenant-scoped'
    );
  });

  it('injects p_restaurant_id into allowlisted tenant RPCs', () => {
    tenantDb(TENANT).rpc('create_order_with_items', {
      p_order: { customer_phone: '9876543210' },
      p_items: [],
    });
    expect(mocks.mockRpc).toHaveBeenCalledWith('create_order_with_items', {
      p_order: { customer_phone: '9876543210' },
      p_items: [],
      p_restaurant_id: TENANT,
    });
  });

  it('injects p_restaurant_id into the rider membership RPCs', () => {
    for (const [name, args] of [
      ['create_rider_join_code', { p_code_hash: 'hash', p_expires_at: '2026-12-11T10:10:00.000Z' }],
      ['redeem_rider_join_code', { p_rider_id: 'rider', p_code_hash: 'hash' }],
      ['disconnect_rider_membership', { p_rider_id: 'rider' }],
    ] as const) {
      vi.clearAllMocks();
      tenantDb(TENANT).rpc(name, args);
      expect(mocks.mockRpc).toHaveBeenCalledWith(name, {
        ...args,
        p_restaurant_id: TENANT,
      });
    }
  });

  it('still rejects RPCs outside the tenant allow-list', () => {
    expect(() => tenantDb(TENANT).rpc('increment_rider_settlement')).toThrow('not tenant-scoped');
  });

  it('injects p_restaurant_id into the tenant settlement RPC', () => {
    tenantDb(TENANT).rpc('settle_rider_week', {
      p_rider_id: 'rider',
      p_week_start: '2026-12-07',
      p_week_end: '2026-12-13',
      p_total_deliveries: 1,
      p_total_earnings: 40,
      p_total_bonus: 0,
      p_total_amount: 40,
      p_notes: null,
      p_delivered_base_pay: 40,
      p_delivered_return_pay: 0,
      p_delivered_peak_pay: 0,
    });
    expect(mocks.mockRpc).toHaveBeenCalledWith('settle_rider_week', {
      p_rider_id: 'rider',
      p_week_start: '2026-12-07',
      p_week_end: '2026-12-13',
      p_total_deliveries: 1,
      p_total_earnings: 40,
      p_total_bonus: 0,
      p_total_amount: 40,
      p_notes: null,
      p_delivered_base_pay: 40,
      p_delivered_return_pay: 0,
      p_delivered_peak_pay: 0,
      p_restaurant_id: TENANT,
    });
  });

  it('injects p_restaurant_id into every recovery OTP RPC', () => {
    for (const [name, args] of [
      [
        'issue_recovery_otp',
        {
          p_id: 'otp',
          p_phone_local: '9876543210',
          p_phone_e164: '+12025550123',
          p_code_hash: 'hash',
          p_request_ip: '203.0.113.10',
          p_ttl_seconds: 300,
          p_max_attempts: 3,
        },
      ],
      ['get_pending_recovery_otp', { p_phone_local: '9876543210' }],
      ['record_recovery_otp_failure', { p_id: 'otp' }],
      ['consume_recovery_otp', { p_id: 'otp' }],
    ] as const) {
      vi.clearAllMocks();
      tenantDb(TENANT).rpc(name, args);
      expect(mocks.mockRpc).toHaveBeenCalledWith(name, {
        ...args,
        p_restaurant_id: TENANT,
      });
    }
  });

  it('injects p_restaurant_id into the delivery RPCs', () => {
    for (const [name, args] of [
      ['verify_delivery_code', { p_order_id: 'order', p_rider_id: 'rider', p_code_hash: 'hash' }],
      ['deliver_order', { p_order_id: 'order', p_rider_id: 'rider' }],
    ] as const) {
      vi.clearAllMocks();
      tenantDb(TENANT).rpc(name, args);
      expect(mocks.mockRpc).toHaveBeenCalledWith(name, {
        ...args,
        p_restaurant_id: TENANT,
      });
    }
  });

  it('injects p_restaurant_id into the average-only dish rating stats RPC', () => {
    tenantDb(TENANT).rpc('get_dish_rating_stats', { p_min_count: 4 });
    expect(mocks.mockRpc).toHaveBeenCalledWith('get_dish_rating_stats', {
      p_min_count: 4,
      p_restaurant_id: TENANT,
    });
  });

  it('rejects an empty tenant id', () => {
    expect(() => tenantDb('')).toThrow('tenantId is required');
  });

  it('exposes the tenant table set, including the S1-01 order graph and S2 rider membership', () => {
    expect(TENANT_TABLES.has('menu_items')).toBe(true);
    expect(TENANT_TABLES.has('restaurant_settings_v2')).toBe(true);
    expect(TENANT_TABLES.has('orders')).toBe(true);
    expect(TENANT_TABLES.has('order_items')).toBe(true);
    expect(TENANT_TABLES.has('payments')).toBe(true);
    expect(TENANT_TABLES.has('customers')).toBe(true);
    expect(TENANT_TABLES.has('dish_ratings')).toBe(true);
    expect(TENANT_TABLES.has('rider_memberships')).toBe(true);
    expect(TENANT_TABLES.has('rider_join_codes')).toBe(true);
    expect(TENANT_TABLES.has('rider_settlements')).toBe(true);
    // riders stays a global identity.
    expect(TENANT_TABLES.has('riders' as unknown as TenantTable)).toBe(false);
  });

  it('scopes rider membership reads and writes to the tenant', () => {
    for (const table of ['rider_memberships', 'rider_join_codes'] as const) {
      vi.clearAllMocks();
      tenantDb(TENANT).select(table);
      expect(mocks.mockFrom).toHaveBeenCalledWith(table);
      expect(mocks.mockEq).toHaveBeenCalledWith('restaurant_id', TENANT);
    }
  });
});
