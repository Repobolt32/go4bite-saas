import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const db = vi.hoisted(() => ({ from: vi.fn() }));
const authMocks = vi.hoisted(() => ({ verifyAdminSession: vi.fn() }));
const credsMocks = vi.hoisted(() => ({
  getDeploymentTenantId: vi.fn(),
  resolveRazorpayCredentials: vi.fn(),
  resetRazorpayTenantCache: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: db.from } }));
vi.mock('@/lib/auth', () => ({ verifyAdminSession: authMocks.verifyAdminSession }));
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

const validPayload = {
  name: 'Go4Bite Kitchen',
  email: 'info@go4bite.local',
  phone: '9876543210',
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
  credsMocks.getDeploymentTenantId.mockReset();
  credsMocks.getDeploymentTenantId.mockResolvedValue('tenant-1');
  credsMocks.resolveRazorpayCredentials.mockReset();
  credsMocks.resetRazorpayTenantCache.mockReset();
  db.from.mockReset();
  vi.mocked(revalidatePath).mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('auth gate', () => {
  it('returns Unauthorized and never touches db when session invalid', async () => {
    authMocks.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
    expect(await getRestaurantProfile()).toEqual({ success: false, error: 'Unauthorized' });
    expect(await saveRestaurantProfile(validPayload)).toEqual({ success: false, error: 'Unauthorized' });
    expect(db.from).not.toHaveBeenCalled();
  });
});

describe('tenant resolution', () => {
  it('returns error mentioning NEXT_PUBLIC_RESTO_ID / clone-config.sql when getDeploymentTenantId rejects', async () => {
    credsMocks.getDeploymentTenantId.mockRejectedValue(
      new Error('NEXT_PUBLIC_RESTO_ID missing - run clone-config.sql')
    );
    const getRes = await getRestaurantProfile();
    expect(getRes.success).toBe(false);
    expect(getRes.error).toMatch(/NEXT_PUBLIC_RESTO_ID|clone-config\.sql/);

    credsMocks.getDeploymentTenantId.mockRejectedValue(
      new Error('NEXT_PUBLIC_RESTO_ID missing - run clone-config.sql')
    );
    const saveRes = await saveRestaurantProfile(validPayload);
    expect(saveRes.success).toBe(false);
    expect(saveRes.error).toMatch(/NEXT_PUBLIC_RESTO_ID|clone-config\.sql/);
    expect(db.from).not.toHaveBeenCalled();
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
    const upsert = vi.fn(async () => ({ error: null }));
    db.from.mockReturnValue({ upsert } as unknown as ReturnType<typeof db.from>);
    const res = await saveRestaurantProfile({ ...validPayload, phone: '98765 43210' });
    expect(res.success).toBe(true);
    expect(upsert).toHaveBeenCalledTimes(1);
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
    const upsert = vi.fn(async () => ({ error: null }));
    db.from.mockReturnValue({ upsert } as unknown as ReturnType<typeof db.from>);
    const res = await saveRestaurantProfile({ ...validPayload, pincode: '110001' });
    expect(res.success).toBe(true);
    expect(upsert).toHaveBeenCalledTimes(1);
  });
});

describe('validation: gstin', () => {
  it('rejects 14-char gstin', async () => {
    const res = await saveRestaurantProfile({ ...validPayload, gstin: 'ABCDE1234F1Z5' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/gstin/i);
    expect(db.from).not.toHaveBeenCalled();
  });
  it('accepts valid 15-char gstin', async () => {
    const upsert = vi.fn(async () => ({ error: null }));
    db.from.mockReturnValue({ upsert } as unknown as ReturnType<typeof db.from>);
    const res = await saveRestaurantProfile({ ...validPayload, gstin: '07ABCDE1234F1Z5' });
    expect(res.success).toBe(true);
    expect(upsert).toHaveBeenCalledTimes(1);
  });
  it('uppercases lowercase gstin consistently (accepts lowercase)', async () => {
    const upsert = vi.fn(async () => ({ error: null }));
    db.from.mockReturnValue({ upsert } as unknown as ReturnType<typeof db.from>);
    const res = await saveRestaurantProfile({ ...validPayload, gstin: '07abcde1234f1z5' });
    expect(res.success).toBe(true);
    const [row] = upsert.mock.calls[0] as [Record<string, unknown>, unknown];
    expect(row.gstin).toBe('07ABCDE1234F1Z5');
  });
});

describe('validation: optional fields', () => {
  it('accepts empty optional fields', async () => {
    const upsert = vi.fn(async () => ({ error: null }));
    db.from.mockReturnValue({ upsert } as unknown as ReturnType<typeof db.from>);
    const res = await saveRestaurantProfile({ ...validPayload, fssai_license: '', iso_license: '' });
    expect(res.success).toBe(true);
    expect(upsert).toHaveBeenCalledTimes(1);
  });
  it('rejects fssai_license with 3 digits', async () => {
    const res = await saveRestaurantProfile({ ...validPayload, fssai_license: '123' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/fssai/i);
    expect(db.from).not.toHaveBeenCalled();
  });
  it('rejects iso_license of 41 chars', async () => {
    const longIso = 'a'.repeat(41);
    const res = await saveRestaurantProfile({ ...validPayload, iso_license: longIso });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/iso/i);
    expect(db.from).not.toHaveBeenCalled();
  });
});

describe('save: upsert', () => {
  it('upserts with correct keys, stores optional empties as null, returns success and revalidates', async () => {
    const upsert = vi.fn(async () => ({ error: null }));
    db.from.mockReturnValue({ upsert } as unknown as ReturnType<typeof db.from>);

    const payload = { ...validPayload, fssai_license: '', iso_license: '' };
    const res = await saveRestaurantProfile(payload);

    expect(res).toEqual({ success: true });
    expect(db.from).toHaveBeenCalledWith('restaurant_profile');
    expect(upsert).toHaveBeenCalledTimes(1);
    const [row, opts] = upsert.mock.calls[0] as [Record<string, unknown>, Record<string, unknown>];
    expect(row.restaurant_id).toBe('tenant-1');
    expect(opts).toEqual({ onConflict: 'restaurant_id' });
    expect(row.fssai_license).toBeNull();
    expect(row.iso_license).toBeNull();
    expect(revalidatePath).toHaveBeenCalledWith('/admin/settings');
  });
});

describe('save: missing table', () => {
  it('returns error matching /supabase db push/ when upsert reports missing table', async () => {
    db.from.mockReturnValue({
      upsert: vi.fn(async () => ({
        error: { message: 'relation "public.restaurant_profile" does not exist' },
      })),
    } as unknown as ReturnType<typeof db.from>);
    const res = await saveRestaurantProfile(validPayload);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/supabase db push/);
  });
});

describe('get: no row', () => {
  it('returns success with 10 empty-string fields when no row exists', async () => {
    db.from.mockReturnValue({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: null, error: null }),
        }),
      }),
    } as unknown as ReturnType<typeof db.from>);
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
    });
  });
});

describe('get: row returned', () => {
  it('maps db row through to response unchanged', async () => {
    const row = {
      name: 'My Shop',
      email: 'shop@example.com',
      phone: '9876543210',
      address: 'Addr',
      city: 'City',
      state: 'State',
      pincode: '110001',
      gstin: '07ABCDE1234F1Z5',
      fssai_license: '12345678901234',
      iso_license: 'ISO',
    };
    db.from.mockReturnValue({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: row, error: null }),
        }),
      }),
    } as unknown as ReturnType<typeof db.from>);
    const res = await getRestaurantProfile();
    expect(res.success).toBe(true);
    expect(res.data).toEqual({ ...row, taxEnabled: false, gstRate: 5, billFooter: '' });
  });
});

describe('get: missing table', () => {
  it('returns error matching /supabase db push/ when select reports missing table', async () => {
    db.from.mockReturnValue({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: null,
            error: { message: 'relation "public.restaurant_profile" does not exist' },
          }),
        }),
      }),
    } as unknown as ReturnType<typeof db.from>);
    const res = await getRestaurantProfile();
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/supabase db push/);
  });
});

const validProfileRow = {
  name: 'Go4Bite Kitchen',
  email: 'info@go4bite.local',
  phone: '9876543210',
  address: '123 MG Road',
  city: 'Bengaluru',
  state: 'Karnataka',
  pincode: '560001',
  gstin: '07ABCDE1234F1Z5',
  fssai_license: '12345678901234',
  iso_license: 'ISO 9001',
};

describe('tax_enabled', () => {
  it('getRestaurantProfile returns taxEnabled false when column absent from row', async () => {
    db.from.mockReturnValueOnce({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { ...validProfileRow }, error: null }) }) }),
    });
    const res = await getRestaurantProfile();
    expect(res.success).toBe(true);
    expect(res.data?.taxEnabled).toBe(false);
  });

  it('getRestaurantProfile returns taxEnabled true when set', async () => {
    db.from.mockReturnValueOnce({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { ...validProfileRow, tax_enabled: true }, error: null }) }) }),
    });
    const res = await getRestaurantProfile();
    expect(res.success).toBe(true);
    expect(res.data?.taxEnabled).toBe(true);
  });

  it('saveRestaurantProfile persists taxEnabled true in upsert payload', async () => {
    let captured: Record<string, unknown> = {};
    db.from.mockReturnValueOnce({
      upsert: async (payload: Record<string, unknown>) => { captured = payload; return { error: null }; },
    });
    const res = await saveRestaurantProfile({ ...validPayload, taxEnabled: true });
    expect(res.success).toBe(true);
    expect(captured.tax_enabled).toBe(true);
  });

  it('saveRestaurantProfile defaults taxEnabled to false when omitted', async () => {
    let captured: Record<string, unknown> = {};
    db.from.mockReturnValueOnce({
      upsert: async (payload: Record<string, unknown>) => { captured = payload; return { error: null }; },
    });
    const res = await saveRestaurantProfile(validPayload);
    expect(res.success).toBe(true);
    expect(captured.tax_enabled).toBe(false);
  });
});

describe('gst rate + bill footer', () => {
  it('defaults gstRate 5 and empty billFooter when columns absent', async () => {
    db.from.mockReturnValueOnce({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { ...validProfileRow }, error: null }) }) }),
    });
    const res = await getRestaurantProfile();
    expect(res.success).toBe(true);
    expect(res.data?.gstRate).toBe(5);
    expect(res.data?.billFooter).toBe('');
  });

  it('maps stored gst_rate and bill_footer', async () => {
    db.from.mockReturnValueOnce({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { ...validProfileRow, gst_rate: 12, bill_footer: 'Hi' }, error: null }) }) }),
    });
    const res = await getRestaurantProfile();
    expect(res.data?.gstRate).toBe(12);
    expect(res.data?.billFooter).toBe('Hi');
  });

  it('persists gst_rate and bill_footer on save', async () => {
    let captured: Record<string, unknown> = {};
    db.from.mockReturnValueOnce({
      upsert: async (payload: Record<string, unknown>) => { captured = payload; return { error: null }; },
    });
    const res = await saveRestaurantProfile({ ...validPayload, gstRate: 12, billFooter: 'Visit' });
    expect(res.success).toBe(true);
    expect(captured.gst_rate).toBe(12);
    expect(captured.bill_footer).toBe('Visit');
  });

  it('defaults gst_rate 5 and stores empty bill_footer as null when omitted', async () => {
    let captured: Record<string, unknown> = {};
    db.from.mockReturnValueOnce({
      upsert: async (payload: Record<string, unknown>) => { captured = payload; return { error: null }; },
    });
    const res = await saveRestaurantProfile(validPayload);
    expect(res.success).toBe(true);
    expect(captured.gst_rate).toBe(5);
    expect(captured.bill_footer).toBeNull();
  });

  it('rejects a gst rate above 100', async () => {
    const res = await saveRestaurantProfile({ ...validPayload, gstRate: 101 });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/gstRate/i);
    expect(db.from).not.toHaveBeenCalled();
  });
});

describe('getPublicCheckoutConfig (VC-6)', () => {
  it('returns taxEnabled and gstRate from DB row', async () => {
    db.from.mockReturnValueOnce({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: { tax_enabled: true, gst_rate: 12 },
            error: null,
          }),
        }),
      }),
    });
    const res = await getPublicCheckoutConfig();
    expect(res).toEqual({
      success: true,
      data: { taxEnabled: true, gstRate: 12 },
    });
  });

  it('falls back to safe defaults when profile row is absent', async () => {
    db.from.mockReturnValueOnce({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: null,
            error: null,
          }),
        }),
      }),
    });
    const res = await getPublicCheckoutConfig();
    expect(res).toEqual({
      success: true,
      data: { taxEnabled: false, gstRate: 5 },
    });
  });

  it('falls back to safe defaults when query errors', async () => {
    db.from.mockReturnValueOnce({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: null,
            error: { message: 'db connection failed' },
          }),
        }),
      }),
    });
    const res = await getPublicCheckoutConfig();
    expect(res).toEqual({
      success: true,
      data: { taxEnabled: false, gstRate: 5 },
    });
  });

  it('falls back to safe defaults when tenantId resolution throws', async () => {
    credsMocks.getDeploymentTenantId.mockRejectedValueOnce(new Error('no tenant'));
    const res = await getPublicCheckoutConfig();
    expect(res).toEqual({
      success: true,
      data: { taxEnabled: false, gstRate: 5 },
    });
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
      expect.objectContaining({ latitude: 12.9716, longitude: 77.5946 })
    );
    expect(updateEq).toHaveBeenCalledWith('restaurant_id', 'tenant-1');
    expect(revalidatePath).toHaveBeenCalledWith('/admin/settings');
    expect(revalidatePath).toHaveBeenCalledWith('/');
    expect(revalidatePath).toHaveBeenCalledWith('/checkout');
  });

  it('returns the db error when the app_settings upsert fails', async () => {
    db.from.mockReturnValue({
      upsert: vi.fn(async () => ({ error: { message: 'write failed' } })),
    } as unknown as ReturnType<typeof db.from>);
    const res = await saveRestaurantLocation({ lat: 12.9716, lng: 77.5946 });
    expect(res).toEqual({ success: false, error: 'write failed' });
  });
});
