import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

type QueryResult = { data?: unknown; error?: { message: string } | null };

const db = vi.hoisted(() => ({ from: vi.fn() }));
const authMocks = vi.hoisted(() => ({ verifyAdminSession: vi.fn() }));
const tenantMocks = vi.hoisted(() => ({ getRequestTenant: vi.fn() }));
const credsMocks = vi.hoisted(() => ({
  getDeploymentTenantId: vi.fn(),
  resolveRazorpayCredentials: vi.fn(),
  resetRazorpayTenantCache: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: db.from } }));
vi.mock('@/lib/auth', () => ({ verifyAdminSession: authMocks.verifyAdminSession }));
vi.mock('@/lib/requestTenant', () => ({ getRequestTenant: tenantMocks.getRequestTenant }));
vi.mock('@/lib/razorpayCredentials', () => credsMocks);
vi.mock('@/lib/razorpay', () => ({
  resetRazorpayClientCache: vi.fn(),
  getRazorpayClient: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/headers', () => ({ headers: vi.fn(async () => ({ get: () => '127.0.0.1' })) }));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: vi.fn(() => ({ allowed: true })) }));
vi.mock('@/lib/clientIp', () => ({ getClientIp: vi.fn(() => '127.0.0.1') }));
vi.mock('@/lib/logger', () => ({
  logger: { log: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

import {
  getRestaurantProfile,
  saveRestaurantProfile,
  saveRestaurantLocation,
  getPublicCheckoutConfig,
} from '@/app/actions/restaurantProfileActions';
import { revalidatePath } from 'next/cache';

const PATH_TENANT_A = {
  kind: 'path' as const,
  tenant: {
    id: 'tenant-a-id',
    slug: 'tenant-a',
    name: 'Tenant A',
    status: 'active',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
  },
};

const PATH_TENANT_B = {
  kind: 'path' as const,
  tenant: {
    id: 'tenant-b-id',
    slug: 'tenant-b',
    name: 'Tenant B',
    status: 'active',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
  },
};

interface RecordedProfileDb {
  selectCalls: Array<{
    table: string;
    columns: string;
    eqs: Array<[string, unknown]>;
  }>;
  upsertCalls: Array<{
    table: string;
    rows: Array<Record<string, unknown>>;
    options: unknown;
  }>;
}

function installProfileDb(options?: {
  selects?: QueryResult[];
  upserts?: QueryResult[];
}): RecordedProfileDb {
  const state: RecordedProfileDb = { selectCalls: [], upsertCalls: [] };
  const selectQueue = [...(options?.selects ?? [])];
  const upsertQueue = [...(options?.upserts ?? [])];

  db.from.mockImplementation((table: string) => {
    if (table !== 'restaurant_profile') {
      throw new Error(`unexpected table ${table}`);
    }
    const builder: Record<string, unknown> = {
      select(columns: string) {
        const record = { table, columns, eqs: [] as Array<[string, unknown]> };
        state.selectCalls.push(record);
        const chain: Record<string, unknown> = {
          eq(column: string, value: unknown) {
            record.eqs.push([column, value]);
            return chain;
          },
          maybeSingle: async () => {
            const next = selectQueue.shift();
            return next ?? { data: null, error: null };
          },
        };
        return chain;
      },
      async upsert(rows: unknown, upsertOptions: unknown) {
        const list = (Array.isArray(rows) ? rows : [rows]) as Array<Record<string, unknown>>;
        state.upsertCalls.push({ table, rows: list, options: upsertOptions });
        return upsertQueue.shift() ?? { error: null };
      },
    };
    return builder;
  });

  return state;
}

const validPayload = {
  name: 'Go4Bite Kitchen',
  email: 'info@go4bite.local',
  phone: '9123456780',
  address: '123 MG Road',
  city: 'Bengaluru',
  state: 'Karnataka',
  pincode: '560001',
  gstin: '07ABCDE1234F1Z5',
  fssai_license: '12345678901234',
  iso_license: 'ISO 9001',
};

const validProfileRow = {
  name: 'Go4Bite Kitchen',
  email: 'info@go4bite.local',
  phone: '9123456780',
  address: '123 MG Road',
  city: 'Bengaluru',
  state: 'Karnataka',
  pincode: '560001',
  gstin: '07ABCDE1234F1Z5',
  fssai_license: '12345678901234',
  iso_license: 'ISO 9001',
};

beforeEach(() => {
  authMocks.verifyAdminSession.mockReset();
  authMocks.verifyAdminSession.mockResolvedValue({ success: true });
  tenantMocks.getRequestTenant.mockReset();
  tenantMocks.getRequestTenant.mockResolvedValue(PATH_TENANT_A);
  credsMocks.getDeploymentTenantId.mockReset();
  credsMocks.getDeploymentTenantId.mockResolvedValue('deployment-tenant-id');
  credsMocks.resolveRazorpayCredentials.mockReset();
  credsMocks.resetRazorpayTenantCache.mockReset();
  db.from.mockReset();
  vi.mocked(revalidatePath).mockReset();
  installProfileDb();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('auth gate', () => {
  it('returns Unauthorized and never touches tenant resolution or db when session invalid', async () => {
    authMocks.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
    expect(await getRestaurantProfile()).toEqual({ success: false, error: 'Unauthorized' });
    expect(await saveRestaurantProfile(validPayload)).toEqual({ success: false, error: 'Unauthorized' });
    expect(tenantMocks.getRequestTenant).not.toHaveBeenCalled();
    expect(db.from).not.toHaveBeenCalled();
  });
});

describe('tenant resolution and isolation', () => {
  it('reads the path tenant profile via tenantDb scoped to that tenant (A vs B)', async () => {
    const dbA = installProfileDb({
      selects: [{ data: { ...validProfileRow, name: 'Kitchen A' }, error: null }],
    });
    tenantMocks.getRequestTenant.mockResolvedValueOnce(PATH_TENANT_A);
    const resA = await getRestaurantProfile();
    expect(resA.success).toBe(true);
    expect(resA.data?.name).toBe('Kitchen A');
    expect(dbA.selectCalls).toHaveLength(1);
    expect(dbA.selectCalls[0].table).toBe('restaurant_profile');
    expect(dbA.selectCalls[0].eqs).toEqual([['restaurant_id', 'tenant-a-id']]);
    expect(credsMocks.getDeploymentTenantId).not.toHaveBeenCalled();

    const dbB = installProfileDb({
      selects: [{ data: { ...validProfileRow, name: 'Kitchen B' }, error: null }],
    });
    tenantMocks.getRequestTenant.mockResolvedValueOnce(PATH_TENANT_B);
    const resB = await getRestaurantProfile();
    expect(resB.success).toBe(true);
    expect(resB.data?.name).toBe('Kitchen B');
    expect(dbB.selectCalls[0].eqs).toEqual([['restaurant_id', 'tenant-b-id']]);
    expect(dbB.selectCalls[0].eqs).not.toContainEqual(['restaurant_id', 'tenant-a-id']);
  });

  it('writes each tenant profile with its own restaurant_id and never the deployment tenant', async () => {
    const dbA = installProfileDb();
    tenantMocks.getRequestTenant.mockResolvedValueOnce(PATH_TENANT_A);
    expect((await saveRestaurantProfile(validPayload)).success).toBe(true);
    expect(dbA.upsertCalls).toHaveLength(1);
    expect(dbA.upsertCalls[0].rows[0].restaurant_id).toBe('tenant-a-id');
    expect(dbA.upsertCalls[0].options).toEqual({ onConflict: 'restaurant_id' });

    const dbB = installProfileDb();
    tenantMocks.getRequestTenant.mockResolvedValueOnce(PATH_TENANT_B);
    expect((await saveRestaurantProfile({ ...validPayload, name: 'Kitchen B' })).success).toBe(true);
    expect(dbB.upsertCalls[0].rows[0].restaurant_id).toBe('tenant-b-id');
    expect(dbB.upsertCalls[0].rows[0].restaurant_id).not.toBe('tenant-a-id');
    expect(credsMocks.getDeploymentTenantId).not.toHaveBeenCalled();
  });

  it('fails closed for an invalid slug on get and save without falling back to the deployment tenant', async () => {
    tenantMocks.getRequestTenant.mockResolvedValue({
      kind: 'invalid',
      error: 'Restaurant not found',
    });
    installProfileDb();

    expect(await getRestaurantProfile()).toEqual({
      success: false,
      error: 'Restaurant not found',
    });
    expect(await saveRestaurantProfile(validPayload)).toEqual({
      success: false,
      error: 'Restaurant not found',
    });
    expect(credsMocks.getDeploymentTenantId).not.toHaveBeenCalled();
    expect(db.from).not.toHaveBeenCalled();
  });

  it('uses the deployment tenant bridge only for apex requests', async () => {
    tenantMocks.getRequestTenant.mockResolvedValue({ kind: 'apex' });
    credsMocks.getDeploymentTenantId.mockResolvedValue('deployment-tenant-id');
    const getDb = installProfileDb({ selects: [{ data: validProfileRow, error: null }] });

    expect((await getRestaurantProfile()).success).toBe(true);
    expect(getDb.selectCalls[0].eqs).toEqual([['restaurant_id', 'deployment-tenant-id']]);

    const saveDb = installProfileDb();
    expect((await saveRestaurantProfile(validPayload)).success).toBe(true);
    expect(saveDb.upsertCalls[0].rows[0].restaurant_id).toBe('deployment-tenant-id');
  });

  it('fails closed on apex when the deployment tenant is unconfigured or throws', async () => {
    tenantMocks.getRequestTenant.mockResolvedValue({ kind: 'apex' });
    credsMocks.getDeploymentTenantId.mockResolvedValue(null);
    const dbState = installProfileDb();

    const getRes = await getRestaurantProfile();
    expect(getRes.success).toBe(false);
    expect(getRes.error).toMatch(/NEXT_PUBLIC_RESTO_ID|clone-config\.sql/);
    const saveRes = await saveRestaurantProfile(validPayload);
    expect(saveRes.success).toBe(false);
    expect(saveRes.error).toMatch(/NEXT_PUBLIC_RESTO_ID|clone-config\.sql/);
    expect(dbState.selectCalls).toHaveLength(0);
    expect(dbState.upsertCalls).toHaveLength(0);

    credsMocks.getDeploymentTenantId.mockRejectedValue(
      new Error('NEXT_PUBLIC_RESTO_ID missing - run clone-config.sql'),
    );
    const errorRes = await getRestaurantProfile();
    expect(errorRes.success).toBe(false);
    expect(errorRes.error).toMatch(/NEXT_PUBLIC_RESTO_ID|clone-config\.sql/);
  });
});

describe('validation: name', () => {
  it('rejects empty name', async () => {
    const res = await saveRestaurantProfile({ ...validPayload, name: '' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/name/i);
    expect(db.from).not.toHaveBeenCalled();
  });
  it('rejects single-char name', async () => {
    const res = await saveRestaurantProfile({ ...validPayload, name: 'A' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/name/i);
    expect(db.from).not.toHaveBeenCalled();
  });
});

describe('validation: email', () => {
  it('rejects invalid email', async () => {
    const res = await saveRestaurantProfile({ ...validPayload, email: 'nope' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/email/i);
    expect(db.from).not.toHaveBeenCalled();
  });
});

describe('validation: phone', () => {
  it('rejects too-short phone', async () => {
    const res = await saveRestaurantProfile({ ...validPayload, phone: '12345' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/phone/i);
    expect(db.from).not.toHaveBeenCalled();
  });
  it('accepts phone with spaces', async () => {
    const state = installProfileDb();
    const res = await saveRestaurantProfile({ ...validPayload, phone: '91234 56780' });
    expect(res.success).toBe(true);
    expect(state.upsertCalls).toHaveLength(1);
    expect(state.upsertCalls[0].rows[0].phone).toBe('9123456780');
  });
});

describe('validation: pincode', () => {
  it('rejects 5-digit pincode', async () => {
    const res = await saveRestaurantProfile({ ...validPayload, pincode: '12345' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/pincode/i);
    expect(db.from).not.toHaveBeenCalled();
  });
  it('rejects 7-digit pincode', async () => {
    const res = await saveRestaurantProfile({ ...validPayload, pincode: '1234567' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/pincode/i);
    expect(db.from).not.toHaveBeenCalled();
  });
  it('accepts valid 6-digit pincode', async () => {
    const state = installProfileDb();
    const res = await saveRestaurantProfile({ ...validPayload, pincode: '110001' });
    expect(res.success).toBe(true);
    expect(state.upsertCalls).toHaveLength(1);
  });
});

describe('validation: gstin', () => {
  it('rejects 14-char gstin', async () => {
    const res = await saveRestaurantProfile({ ...validPayload, gstin: 'ABCDE1234F1Z5' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/gstin/i);
    expect(db.from).not.toHaveBeenCalled();
  });
  it('accepts valid 15-char gstin and uppercases lowercase input', async () => {
    const state = installProfileDb();
    const res = await saveRestaurantProfile({ ...validPayload, gstin: '07abcde1234f1z5' });
    expect(res.success).toBe(true);
    expect(state.upsertCalls[0].rows[0].gstin).toBe('07ABCDE1234F1Z5');
  });
});

describe('validation: optional fields', () => {
  it('accepts empty optional fields', async () => {
    const state = installProfileDb();
    const res = await saveRestaurantProfile({ ...validPayload, fssai_license: '', iso_license: '' });
    expect(res.success).toBe(true);
    expect(state.upsertCalls).toHaveLength(1);
  });
  it('rejects fssai_license with 3 digits', async () => {
    const res = await saveRestaurantProfile({ ...validPayload, fssai_license: '123' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/fssai/i);
    expect(db.from).not.toHaveBeenCalled();
  });
  it('rejects iso_license of 41 chars', async () => {
    const res = await saveRestaurantProfile({ ...validPayload, iso_license: 'a'.repeat(41) });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/iso/i);
    expect(db.from).not.toHaveBeenCalled();
  });
});

describe('visiting card address', () => {
  it('trims outer whitespace and preserves internal newlines on save', async () => {
    const state = installProfileDb();
    const address = '  Ground Floor\nNear Clock Tower\nBengaluru 560001  ';
    const res = await saveRestaurantProfile({ ...validPayload, visiting_card_address: address });

    expect(res.success).toBe(true);
    expect(state.upsertCalls[0].rows[0].visiting_card_address).toBe(
      'Ground Floor\nNear Clock Tower\nBengaluru 560001',
    );
  });

  it('stores blank or omitted visiting card address as null', async () => {
    const state = installProfileDb();
    expect((await saveRestaurantProfile({ ...validPayload, visiting_card_address: '   ' })).success).toBe(true);
    expect(state.upsertCalls[0].rows[0].visiting_card_address).toBeNull();

    expect((await saveRestaurantProfile(validPayload)).success).toBe(true);
    expect(state.upsertCalls[1].rows[0].visiting_card_address).toBeNull();
  });

  it('accepts exactly 300 characters and rejects 301', async () => {
    const state = installProfileDb();
    const ok = await saveRestaurantProfile({
      ...validPayload,
      visiting_card_address: 'a'.repeat(300),
    });
    expect(ok.success).toBe(true);
    expect(state.upsertCalls[0].rows[0].visiting_card_address).toHaveLength(300);

    const tooLong = await saveRestaurantProfile({
      ...validPayload,
      visiting_card_address: 'a'.repeat(301),
    });
    expect(tooLong.success).toBe(false);
    expect(tooLong.error).toBe('visiting_card_address must be at most 300 characters');
    expect(state.upsertCalls).toHaveLength(1);
  });

  it('selects and maps visiting_card_address on get, defaulting to empty string when absent', async () => {
    const withAddress = installProfileDb({
      selects: [{ data: { ...validProfileRow, visiting_card_address: 'Line 1\nLine 2' }, error: null }],
    });
    const res = await getRestaurantProfile();
    expect(res.success).toBe(true);
    expect(res.data?.visiting_card_address).toBe('Line 1\nLine 2');
    expect(withAddress.selectCalls[0].columns).toContain('visiting_card_address');

    installProfileDb({ selects: [{ data: validProfileRow, error: null }] });
    const without = await getRestaurantProfile();
    expect(without.success).toBe(true);
    expect(without.data?.visiting_card_address).toBe('');
  });
});

describe('save: upsert', () => {
  it('upserts scoped to tenant with correct keys, optional empties as null, returns success and revalidates', async () => {
    const state = installProfileDb();

    const payload = { ...validPayload, fssai_license: '', iso_license: '' };
    const res = await saveRestaurantProfile(payload);

    expect(res).toEqual({ success: true });
    expect(db.from).toHaveBeenCalledWith('restaurant_profile');
    expect(state.upsertCalls).toHaveLength(1);
    const { rows, options } = state.upsertCalls[0];
    const row = rows[0];
    expect(row.restaurant_id).toBe('tenant-a-id');
    expect(options).toEqual({ onConflict: 'restaurant_id' });
    expect(row.fssai_license).toBeNull();
    expect(row.iso_license).toBeNull();
    expect(revalidatePath).toHaveBeenCalledWith('/admin/settings');
  });
});

describe('save: missing table', () => {
  it('returns error matching /supabase db push/ when upsert reports missing table', async () => {
    installProfileDb({
      upserts: [{ error: { message: 'relation "public.restaurant_profile" does not exist' } }],
    });
    const res = await saveRestaurantProfile(validPayload);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/supabase db push/);
  });
});

describe('get: no row', () => {
  it('returns success with empty defaults when no row exists', async () => {
    installProfileDb({ selects: [{ data: null, error: null }] });
    const res = await getRestaurantProfile();
    expect(res.success).toBe(true);
    expect(res.data).toEqual({
      name: '',
      email: '',
      phone: '',
      address: '',
      city: '',
      state: '',
      pincode: '',
      gstin: '',
      fssai_license: '',
      iso_license: '',
      gstRate: 5,
      billFooter: '',
      taxEnabled: false,
      visiting_card_address: '',
    });
  });
});

describe('get: row returned', () => {
  it('maps db row through to response unchanged', async () => {
    installProfileDb({ selects: [{ data: validProfileRow, error: null }] });
    const res = await getRestaurantProfile();
    expect(res.success).toBe(true);
    expect(res.data).toEqual({
      ...validProfileRow,
      taxEnabled: false,
      gstRate: 5,
      billFooter: '',
      visiting_card_address: '',
    });
  });
});

describe('get: missing table', () => {
  it('returns error matching /supabase db push/ when select reports missing table', async () => {
    installProfileDb({
      selects: [
        {
          data: null,
          error: { message: 'relation "public.restaurant_profile" does not exist' },
        },
      ],
    });
    const res = await getRestaurantProfile();
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/supabase db push/);
  });
});

describe('tax_enabled', () => {
  it('getRestaurantProfile returns taxEnabled false when column absent from row', async () => {
    installProfileDb({ selects: [{ data: { ...validProfileRow }, error: null }] });
    const res = await getRestaurantProfile();
    expect(res.success).toBe(true);
    expect(res.data?.taxEnabled).toBe(false);
  });

  it('getRestaurantProfile returns taxEnabled true when set', async () => {
    installProfileDb({
      selects: [{ data: { ...validProfileRow, tax_enabled: true }, error: null }],
    });
    const res = await getRestaurantProfile();
    expect(res.success).toBe(true);
    expect(res.data?.taxEnabled).toBe(true);
  });

  it('saveRestaurantProfile persists taxEnabled true in upsert payload', async () => {
    const state = installProfileDb();
    const res = await saveRestaurantProfile({ ...validPayload, taxEnabled: true });
    expect(res.success).toBe(true);
    expect(state.upsertCalls[0].rows[0].tax_enabled).toBe(true);
  });

  it('saveRestaurantProfile defaults taxEnabled to false when omitted', async () => {
    const state = installProfileDb();
    const res = await saveRestaurantProfile(validPayload);
    expect(res.success).toBe(true);
    expect(state.upsertCalls[0].rows[0].tax_enabled).toBe(false);
  });
});

describe('gst rate + bill footer', () => {
  it('defaults gstRate 5 and empty billFooter when columns absent', async () => {
    installProfileDb({ selects: [{ data: { ...validProfileRow }, error: null }] });
    const res = await getRestaurantProfile();
    expect(res.success).toBe(true);
    expect(res.data?.gstRate).toBe(5);
    expect(res.data?.billFooter).toBe('');
  });

  it('maps stored gst_rate and bill_footer', async () => {
    installProfileDb({
      selects: [{ data: { ...validProfileRow, gst_rate: 12, bill_footer: 'Hi' }, error: null }],
    });
    const res = await getRestaurantProfile();
    expect(res.data?.gstRate).toBe(12);
    expect(res.data?.billFooter).toBe('Hi');
  });

  it('persists gst_rate and bill_footer on save', async () => {
    const state = installProfileDb();
    const res = await saveRestaurantProfile({ ...validPayload, gstRate: 12, billFooter: 'Visit' });
    expect(res.success).toBe(true);
    expect(state.upsertCalls[0].rows[0].gst_rate).toBe(12);
    expect(state.upsertCalls[0].rows[0].bill_footer).toBe('Visit');
  });

  it('defaults gst_rate 5 and stores empty bill_footer as null when omitted', async () => {
    const state = installProfileDb();
    const res = await saveRestaurantProfile(validPayload);
    expect(res.success).toBe(true);
    expect(state.upsertCalls[0].rows[0].gst_rate).toBe(5);
    expect(state.upsertCalls[0].rows[0].bill_footer).toBeNull();
  });

  it('rejects a gst rate above 100', async () => {
    const res = await saveRestaurantProfile({ ...validPayload, gstRate: 101 });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/gstRate/i);
    expect(db.from).not.toHaveBeenCalled();
  });
});

describe('getPublicCheckoutConfig (VC-6)', () => {
  it('returns taxEnabled and gstRate from DB row scoped to the path tenant', async () => {
    const state = installProfileDb({
      selects: [{ data: { tax_enabled: true, gst_rate: 12 }, error: null }],
    });
    const res = await getPublicCheckoutConfig();
    expect(res).toEqual({
      success: true,
      data: { taxEnabled: true, gstRate: 12 },
    });
    expect(state.selectCalls[0].eqs).toEqual([['restaurant_id', 'tenant-a-id']]);
  });

  it('falls back to safe defaults when profile row is absent', async () => {
    installProfileDb({ selects: [{ data: null, error: null }] });
    const res = await getPublicCheckoutConfig();
    expect(res).toEqual({
      success: true,
      data: { taxEnabled: false, gstRate: 5 },
    });
  });

  it('falls back to safe defaults when query errors', async () => {
    installProfileDb({ selects: [{ data: null, error: { message: 'db connection failed' } }] });
    const res = await getPublicCheckoutConfig();
    expect(res).toEqual({
      success: true,
      data: { taxEnabled: false, gstRate: 5 },
    });
  });

  it('falls back to safe defaults when tenantId resolution throws', async () => {
    tenantMocks.getRequestTenant.mockRejectedValueOnce(new Error('no tenant'));
    installProfileDb();
    const res = await getPublicCheckoutConfig();
    expect(res).toEqual({
      success: true,
      data: { taxEnabled: false, gstRate: 5 },
    });
  });

  it('fails closed for an invalid slug without querying the deployment tenant', async () => {
    tenantMocks.getRequestTenant.mockResolvedValueOnce({ kind: 'invalid', error: 'Unknown' });
    installProfileDb();
    const res = await getPublicCheckoutConfig();
    expect(res).toEqual({ success: true, data: { taxEnabled: false, gstRate: 5 } });
    expect(db.from).not.toHaveBeenCalled();
  });
});

describe('saveRestaurantLocation', () => {
  it('returns Unauthorized and never touches db when session invalid', async () => {
    authMocks.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
    const res = await saveRestaurantLocation({ lat: 12.9716, lng: 77.5946 });
    expect(res).toEqual({ success: false, error: 'Unauthorized' });
    expect(db.from).not.toHaveBeenCalled();
  });

  it('rejects zero and out-of-range coordinates', async () => {
    expect((await saveRestaurantLocation({ lat: 0, lng: 0 })).success).toBe(false);
    expect((await saveRestaurantLocation({ lat: 91, lng: 77.59 })).success).toBe(false);
    expect((await saveRestaurantLocation({ lat: 12.97, lng: 181 })).success).toBe(false);
    expect(db.from).not.toHaveBeenCalled();
  });

  it('upserts app_settings and syncs restaurants, then revalidates', async () => {
    tenantMocks.getRequestTenant.mockResolvedValue({ kind: 'apex' });
    credsMocks.getDeploymentTenantId.mockResolvedValue('tenant-1');
    const appUpsert = vi.fn(async () => ({ error: null }));
    const updateEq = vi.fn(async () => ({ error: null }));
    const update = vi.fn(() => ({ eq: updateEq }));
    db.from.mockImplementation((table: string) => {
      if (table === 'app_settings') return { upsert: appUpsert };
      if (table === 'restaurants') return { update };
      throw new Error(`unexpected table ${table}`);
    });

    const res = await saveRestaurantLocation({ lat: 12.9716, lng: 77.5946 });

    expect(res).toEqual({ success: true, data: { lat: 12.9716, lng: 77.5946 } });
    expect(db.from).toHaveBeenCalledWith('app_settings');
    expect(appUpsert).toHaveBeenCalledWith({ id: '1', resto_lat: 12.9716, resto_lng: 77.5946 });
    expect(db.from).toHaveBeenCalledWith('restaurants');
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ latitude: 12.9716, longitude: 77.5946 }),
    );
    expect(updateEq).toHaveBeenCalledWith('restaurant_id', 'tenant-1');
    expect(revalidatePath).toHaveBeenCalledWith('/admin/settings');
    expect(revalidatePath).toHaveBeenCalledWith('/');
    expect(revalidatePath).toHaveBeenCalledWith('/checkout');
  });

  it('returns the db error when the app_settings upsert fails', async () => {
    tenantMocks.getRequestTenant.mockResolvedValue({ kind: 'apex' });
    credsMocks.getDeploymentTenantId.mockResolvedValue('tenant-1');
    db.from.mockReturnValue({
      upsert: vi.fn(async () => ({ error: { message: 'write failed' } })),
    } as unknown as ReturnType<typeof db.from>);
    const res = await saveRestaurantLocation({ lat: 12.9716, lng: 77.5946 });
    expect(res).toEqual({ success: false, error: 'write failed' });
  });
});
