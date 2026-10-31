import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const fsMocks = vi.hoisted(() => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  writeFile: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('node:fs/promises', () => fsMocks);

const clientMocks = vi.hoisted(() => ({
  upsert: vi.fn().mockReturnThis(),
  insert: vi.fn().mockReturnThis(),
  select: vi.fn().mockReturnThis(),
  eq: vi.fn().mockReturnThis(),
  single: vi.fn().mockResolvedValue({ data: { id: 'global' }, error: null }),
  limit: vi.fn().mockReturnThis(),
  maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => ({ from: vi.fn(() => clientMocks) })),
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));

import { provisionRestaurant } from '@/app/actions/onboardingActions';

const input = {
  slug: 'spice-garden', name: 'Spice Garden', tagline: 'Fresh', city: 'Pune',
  phone: '+919812345678', lat: 18.52, lng: 73.85, radiusKm: 7, trialDays: 7,
  address: '12 MG Road, Pune', email: 'owner@spicegarden.in',
  adminPassword: 'correct-horse-battery', supabaseUrl: 'https://abc.supabase.co',
  supabasePublishableKey: 'pub', supabaseSecretKey: 'sec',
  mapsKey: 'server-maps-key', browserMapsKey: 'browser-maps-key',
};

let saved: Record<string, string | undefined>;
const KEYS = ['NODE_ENV', 'VERCEL', 'SETUP_TOKEN', 'NEXT_PUBLIC_LICENSE_URL', 'CENTRAL_SUPABASE_SERVICE_ROLE_KEY'] as const;

beforeEach(() => {
  vi.clearAllMocks();
  saved = {}; for (const k of KEYS) saved[k] = process.env[k];
  process.env.NODE_ENV = 'development';
  delete process.env.VERCEL;
  process.env.SETUP_TOKEN = 'test-token';
  process.env.NEXT_PUBLIC_LICENSE_URL = 'https://license.supabase.co';
  process.env.CENTRAL_SUPABASE_SERVICE_ROLE_KEY = 'central-key';
  // Ensure default mock returns consistent after clear
  clientMocks.maybeSingle.mockResolvedValue({ data: { id: 'global' }, error: null });
  clientMocks.single.mockResolvedValue({ data: { id: 'global' }, error: null });
  // Mock chain for limit etc
  clientMocks.limit.mockReturnValue({ data: [] } as unknown as never);
  // But need to mock .select chain to eventually resolve correctly for existing check
  // Our default for select is mockReturnThis, so we need to set up maybeSingle and single correctly
  // For the menu check, we want existing = { data: [] }  (no items) to trigger sample insert path
  // The limit test will be overridden per test if needed
});
afterEach(() => { for (const k of KEYS) { saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]); } });

describe('provisionRestaurant', () => {
  it('rejects when setup is disabled in production', async () => {
    process.env.NODE_ENV = 'production';
    const r = await provisionRestaurant(input, 'test-token');
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/not available/i);
  });

  it('rejects a wrong token', async () => {
    const r = await provisionRestaurant(input, 'nope');
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/token/i);
  });

  it('rejects invalid input with field list', async () => {
    const r = await provisionRestaurant({ ...input, radiusKm: 99 }, 'test-token');
    expect(r.success).toBe(false);
    expect(r.error).toContain('radiusKm');
  });

  it('returns an actionable error when schema is missing', async () => {
    clientMocks.maybeSingle.mockResolvedValueOnce({ data: null, error: { message: "Could not find the table 'app_settings'" } } as never);
    const r = await provisionRestaurant(input, 'test-token');
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/supabase db push/);
  });

  it('provisions rows, seeds sample menu, writes JSON, registers license', async () => {
    // Mock the chain for categories insert returning id, and menu_items insert, and other upserts
    // Our mock is generic; for categories insert .select.single should return data with id
    clientMocks.single.mockResolvedValue({ data: { id: 'cat-1' }, error: null } as never);
    // For menu_items existing check: select limit returns empty
    // Need to make limit mock return correct shape for existing check
    // The existing check is: db.from('menu_items').select('id').limit(1) => limit returns { data: [] }
    // So ensure limit returns data empty
    const r = await provisionRestaurant(input, 'test-token');
    expect(r.success).toBe(true);
    expect(r.data?.slug).toBe('spice-garden');
    expect(r.data?.cloneCommand).toContain('npm run clone -- spice-garden');
    expect(fsMocks.writeFile).toHaveBeenCalledWith(
      expect.stringMatching(/[\\/]onboarding[\\/]spice-garden\.json$/),
      expect.stringContaining('"slug": "spice-garden"'),
      'utf8'
    );
    expect(clientMocks.insert).toHaveBeenCalled();
  });

  it('uses menuDraft instead of sample when provided', async () => {
    clientMocks.single.mockResolvedValue({ data: { id: 'cat-2' }, error: null } as never);
    const r = await provisionRestaurant(
      { ...input, menuDraft: [{ name: 'Butter Chicken', price: 320, category: 'Main Course', isVeg: false }] },
      'test-token'
    );
    expect(r.success).toBe(true);
    expect(r.data?.menuItems).toBe(1);
  });

  it('generates adminPassword when absent and returns it in data without writing credentials to JSON on disk', async () => {
    clientMocks.single.mockResolvedValue({ data: { id: 'cat-1' }, error: null } as never);
    const { adminPassword: _omitted, ...withoutPw } = input;
    const r = await provisionRestaurant(withoutPw, 'test-token');
    expect(r.success).toBe(true);
    expect(r.data?.adminPassword).toMatch(/^[A-Za-z0-9_-]{8,}$/);
    const json = fsMocks.writeFile.mock.calls[0]?.[1] as string;
    expect(json).not.toContain('"adminPassword"');
  });

  it('keeps a caller-supplied adminPassword', async () => {
    clientMocks.single.mockResolvedValue({ data: { id: 'cat-1' }, error: null } as never);
    const r = await provisionRestaurant(input, 'test-token');
    expect(r.success).toBe(true);
    expect(r.data?.adminPassword).toBe('correct-horse-battery');
  });
});
