import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';

const mocks = vi.hoisted(() => ({
  mockVerifyAdminSession: vi.fn(),
  mockVerifyRiderToken: vi.fn(),
  mockVerifyRiderSession: vi.fn(),
  mockSingle: vi.fn(),
  mockFrom: vi.fn(),
  mockSelect: vi.fn(),
  mockEq: vi.fn(),
  mockRequireTenant: vi.fn(),
  mockTenantDb: vi.fn(),
  mockTenantMaybeSingle: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.mockVerifyAdminSession,
  verifyRiderToken: mocks.mockVerifyRiderToken,
  verifyRiderSession: mocks.mockVerifyRiderSession,
}));

vi.mock('@/lib/tenant', () => ({
  requireTenant: mocks.mockRequireTenant,
  TenantResolutionError: class TenantResolutionError extends Error {},
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: mocks.mockTenantDb,
}));

const requestTenantMocks = vi.hoisted(() => ({
  mockGetRequestTenant: vi.fn(),
}));

vi.mock('@/lib/requestTenant', () => ({
  getRequestTenant: requestTenantMocks.mockGetRequestTenant,
  resolveReadTenant: vi.fn(async () => ({ ok: true, tenantId: 'tenant-1', source: 'path' })),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
  },
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

import { getRestaurantSettings } from '@/app/actions/ownerActions';
import { verifyRiderExists } from '@/app/actions/riderActions';
import { logger } from '@/lib/logger';

const PII_PHONE = ['98765', '43210'].join(' ');

describe('HUNT-022 — Operational reads callable without a gate', () => {
  const REAL_RIDER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const RANDOM_RIDER_ID = '99999999-8888-7777-6666-555555555555';
  const VALID_UUID = '11111111-2222-3333-4444-555555555555';

  beforeEach(() => {
    vi.clearAllMocks();
    // Default chain for supabase
    const chain: Record<string, unknown> = {
      select: mocks.mockSelect,
      eq: mocks.mockEq,
      single: mocks.mockSingle,
    };
    mocks.mockFrom.mockReturnValue(chain as unknown as ReturnType<typeof mocks.mockFrom>);
    mocks.mockSelect.mockReturnValue(chain as unknown as ReturnType<typeof mocks.mockSelect>);
    mocks.mockEq.mockReturnValue(chain as unknown as ReturnType<typeof mocks.mockEq>);
    // Default admin/rider auth: unauthorized (for unauthenticated tests)
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
    mocks.mockVerifyRiderToken.mockResolvedValue({ success: false, error: 'Unauthorized' });
    mocks.mockVerifyRiderSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
    mocks.mockRequireTenant.mockResolvedValue({
      id: 'tenant-1',
      slug: 'demo',
      name: 'Demo',
      status: 'active',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    });
    mocks.mockTenantMaybeSingle.mockResolvedValue({ data: null, error: null });
    mocks.mockTenantDb.mockReturnValue({
      select: vi.fn(() => ({ maybeSingle: mocks.mockTenantMaybeSingle })),
    });
    requestTenantMocks.mockGetRequestTenant.mockResolvedValue({
      kind: 'path',
      tenant: {
        id: 'tenant-1',
        slug: 'demo',
        name: 'Demo',
        status: 'active',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
      },
    });
  });

  it('getRestaurantSettings unauthenticated → Unauthorized, no data', async () => {
    mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

    const result = await getRestaurantSettings();

    expect(result.success).toBe(false);
    expect(result.error).toBe('Unauthorized');
    expect((result as unknown as { data?: unknown }).data).toBeUndefined();
    expect(mocks.mockFrom).not.toHaveBeenCalled();
  });

  it('verifyRiderExists without session real vs random → identical generic Unauthorized, no data leak', async () => {
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
    mocks.mockVerifyRiderSession.mockResolvedValue({ success: false, error: 'Unauthorized' });

    const realResult = await verifyRiderExists(REAL_RIDER_ID);
    const randomResult = await verifyRiderExists(RANDOM_RIDER_ID);

    expect(realResult).toEqual({ success: false, error: 'Unauthorized' });
    expect(randomResult).toEqual({ success: false, error: 'Unauthorized' });
    expect(realResult).toEqual(randomResult);
    // No DB query for unauthenticated
    expect(mocks.mockFrom).not.toHaveBeenCalled();
  });

  it('verifyRiderExists with sessionToken but mismatched riderId → Unauthorized (no oracle)', async () => {
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
    mocks.mockVerifyRiderToken.mockResolvedValue({
      success: true,
      session: { id: REAL_RIDER_ID, name: 'Rider', phone: '9999999999' },
    });

    const result = await verifyRiderExists(RANDOM_RIDER_ID, 'valid-token-for-real-rider');

    expect(result.success).toBe(false);
    expect(result.error).toBe('Unauthorized');
  });

  it('getRestaurantSettings authorized admin succeeds and overlays tenant v2 settings', async () => {
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    mocks.mockSingle.mockResolvedValueOnce({
      data: { id: 1, prep_time_minutes: 20, auto_reject_minutes: 5, cancellation_fee: 0, min_order_amount: 0 },
      error: null,
    });
    mocks.mockTenantMaybeSingle.mockResolvedValueOnce({
      data: {
        auto_reject_minutes: 12,
        cancellation_fee_type: 'flat',
        cancellation_fee: 35,
        min_order_amount: 150,
        open_time: '09:00:00',
        close_time: '21:30:00',
        prep_time_minutes: 30,
      },
      error: null,
    });

    const result = await getRestaurantSettings();

    expect(result.success).toBe(true);
    expect(mocks.mockTenantDb).toHaveBeenCalledWith('tenant-1');
    expect(result.data).toEqual({
      id: 1,
      prep_time_minutes: 30,
      auto_reject_minutes: 12,
      cancellation_fee_type: 'flat',
      cancellation_fee: 35,
      min_order_amount: 150,
      open_time: '09:00:00',
      close_time: '21:30:00',
    });
  });

  it('verifyRiderExists authorized rider (own id + token) succeeds when active', async () => {
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
    mocks.mockVerifyRiderToken.mockResolvedValue({
      success: true,
      session: { id: VALID_UUID, name: 'Rider', phone: '9999999999' },
    });
    mocks.mockSingle.mockResolvedValueOnce({ data: { id: VALID_UUID }, error: null });

    const result = await verifyRiderExists(VALID_UUID, 'valid-token');

    expect(result.success).toBe(true);
    expect(mocks.mockFrom).toHaveBeenCalledWith('riders');
  });

  it('verifyRiderExists authorized admin succeeds for any riderId', async () => {
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    mocks.mockSingle.mockResolvedValueOnce({ data: { id: RANDOM_RIDER_ID }, error: null });

    const result = await verifyRiderExists(RANDOM_RIDER_ID);

    expect(result.success).toBe(true);
  });

  it('verifyRiderExists authorized rider still fails for inactive rider (DB check)', async () => {
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
    mocks.mockVerifyRiderToken.mockResolvedValue({
      success: true,
      session: { id: VALID_UUID, name: 'Rider', phone: '9999999999' },
    });
    mocks.mockSingle.mockResolvedValueOnce({ data: null, error: { message: 'not found' } });

    const result = await verifyRiderExists(VALID_UUID, 'valid-token');

    expect(result.success).toBe(false);
    expect(result.error).toBe('Rider not found');
  });
});

describe('HUNT-023 — Runtime env docs + error observability drift', () => {
  it('.env.example documents TRUST_PROXY, NEXT_PUBLIC_GRACE_PERIOD_MS, NEXT_PUBLIC_APP_BUILD_ID, E2E_ALLOWED', () => {
    const envExamplePath = path.resolve(process.cwd(), '.env.example');
    const content = fs.readFileSync(envExamplePath, 'utf-8');
    expect(content).toContain('TRUST_PROXY');
    expect(content).toContain('NEXT_PUBLIC_GRACE_PERIOD_MS');
    expect(content).toContain('NEXT_PUBLIC_APP_BUILD_ID');
    expect(content).toContain('E2E_ALLOWED');
    // Ensure they have safe placeholders, not empty or real secrets
    expect(content).toMatch(/TRUST_PROXY\s*=\s*(false|0|true|1)/);
    expect(content).toMatch(/NEXT_PUBLIC_GRACE_PERIOD_MS\s*=\s*\d+/);
    expect(content).toMatch(/NEXT_PUBLIC_APP_BUILD_ID\s*=\s*\S+/);
    expect(content).toMatch(/^E2E_ALLOWED\s*=\s*false$/m);
    // No real secret values should appear
    expect(content).not.toMatch(/sk_live|rzp_live|your_real_secret/i);
  });

  it('logger.error sanitizes PII/secrets and records actionable redacted runtime failure', () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const errorWithPii = {
      message: 'DB failed',
      customer_phone: '+91 9876543210',
      address: '123 Main St',
      token: 'secret-jwt-token',
      password: 'hunter2',
      nested: { phone: '9876543210', address: 'hidden' },
    };

    logger.error('[test] Controlled non-prod server/action error:', 'phone +91 ' + PII_PHONE, errorWithPii);

    expect(consoleSpy).toHaveBeenCalled();
    const callArgs = consoleSpy.mock.calls[0];
    // prefix is first arg, sanitized rest are subsequent args
    expect(callArgs[0]).toBe('[test] Controlled non-prod server/action error:');
    // phone in rest string should be masked
    const phoneArg = callArgs[1] as string;
    expect(phoneArg).not.toContain(PII_PHONE);
    expect(phoneArg).toContain('***-***-****');
    // object keys with pii should be redacted
    const objArg = callArgs[2] as Record<string, unknown>;
    expect(objArg.customer_phone).toBe('[REDACTED]');
    expect(objArg.address).toBe('[REDACTED]');
    expect(objArg.token).toBe('[REDACTED]');
    expect(objArg.password).toBe('[REDACTED]');
    expect((objArg.nested as Record<string, unknown>).phone).toBe('[REDACTED]');
    // Ensure raw secrets not present in serialized call
    const serialized = JSON.stringify(callArgs);
    expect(serialized).not.toContain('secret-jwt-token');
    expect(serialized).not.toContain('hunter2');
    expect(serialized).not.toContain('+91 9876543210');

    consoleSpy.mockRestore();
  });

  it('logger.error redacts phone pattern in plain string arg', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    logger.error('[prefix]', 'call failed for +91 ' + PII_PHONE + ' at address');
    const callArgs = spy.mock.calls[0];
    const phoneString = callArgs[1] as string;
    expect(phoneString).not.toContain(PII_PHONE);
    expect(phoneString).toContain('***-***-****');
    spy.mockRestore();
  });
});
