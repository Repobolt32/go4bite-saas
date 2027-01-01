// @vitest-environment node
/**
 * VC-2.4a — a DB dump must not reveal usable pickup codes: store a keyed hash
 * plus an encrypted copy for the owner panel, never plaintext.
 * VC-2.4b — only the owner can read the code; the rider enters it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { RIDER, ORDER, RESTAURANT } = vi.hoisted(() => ({
  RIDER: '11111111-1111-4111-8111-111111111111',
  ORDER: '22222222-2222-4222-8222-222222222222',
  RESTAURANT: '66666666-6666-4666-8666-666666666666',
}));

const mocks = vi.hoisted(() => ({
  ordersSingle: vi.fn(),
  upsert: vi.fn(),
  codeRowSingle: vi.fn(),
  from: vi.fn(),
  rpc: vi.fn(),
  rateLimit: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/orderRoute', () => ({ ensureOrderRoutePolyline: vi.fn(async () => undefined) }));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: mocks.rateLimit }));
vi.mock('@/lib/auth', () => ({
  verifyAdminSession: vi.fn(async () => ({ success: true })),
  verifyRiderToken: vi.fn(async () => ({ success: true, session: { id: RIDER } })),
  verifyRiderSession: vi.fn(async () => ({ success: true })),
  signRiderSession: vi.fn(async () => 'tok'),
}));
vi.mock('@/lib/validation', () => ({
  isValidUUID: (id: string) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
  isValidLatLng: () => true,
  getRestoCoordinates: () => ({ lat: 24.79, lng: 85.01 }),
}));
vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.from, rpc: mocks.rpc },
}));

import { verifyRiderPickupCode } from '@/app/actions/riderActions.server';
import { getOrderPickupCode } from '@/app/actions/ownerActions';
import { mintPickupCode } from '@/lib/pickupCode';
import { decryptPickupOtp, hashPickupOtp } from '@/lib/pickupOtp';
import { verifyAdminSession } from '@/lib/auth';

function installFromMock() {
  mocks.from.mockImplementation((table: string) => {
    if (table === 'orders') {
      const chain = {
        eq: () => chain,
        single: mocks.ordersSingle,
        maybeSingle: mocks.ordersSingle,
      };
      return { select: () => chain } as never;
    }
    if (table === 'riders') {
      const single = vi.fn().mockResolvedValue({
        data: {
          id: RIDER,
          rider_memberships: [
            { id: 'membership-1', restaurant_id: RESTAURANT, status: 'active' },
          ],
        },
        error: null,
      });
      return {
        select: () => ({ eq: () => ({ eq: () => ({ single }) }) }),
      } as never;
    }
    if (table === 'order_pickup_codes') {
      const countChain = {
        eq: () => countChain,
        is: () => countChain,
        then: (resolve: (value: { count: number }) => void) => resolve({ count: 0 }),
      };
      return {
        select: (_cols: string, opts?: { head?: boolean }) => {
          if (opts?.head) return countChain;
          const codeChain = {
            eq: () => codeChain,
            maybeSingle: mocks.codeRowSingle,
            single: mocks.codeRowSingle,
          };
          return codeChain;
        },
        upsert: (row: unknown) => mocks.upsert(row),
      } as never;
    }
    throw new Error(`unexpected table: ${table}`);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.PICKUP_OTP_SECRET = 'test_pickup_otp_secret_32_bytes_long!';
  mocks.rateLimit.mockReturnValue({ allowed: true, remaining: 9 });
  mocks.upsert.mockResolvedValue({ error: null });
  mocks.ordersSingle.mockResolvedValue({
    data: { rider_id: RIDER, order_status: 'ready', restaurant_id: RESTAURANT },
    error: null,
  });
  installFromMock();
});

describe('VC-2.4a pickup code storage', () => {
  it('stores a hash + encrypted copy, never the plaintext code', async () => {
    const res = await mintPickupCode(ORDER, RESTAURANT);
    expect(res.success).toBe(true);

    const row = mocks.upsert.mock.calls[0][0] as {
      order_id: string;
      restaurant_id: string;
      code_hash: string;
      code_enc: string;
      [key: string]: unknown;
    };
    const plaintext = decryptPickupOtp(row.code_enc);

    expect(plaintext).toMatch(/^\d{6}$/);
    expect(row.code_hash).toMatch(/^[0-9a-f]{64}$/i);
    expect(row.code_hash).not.toBe(plaintext);
    expect(row.code).toBeUndefined();
    expect(row.otp_code).toBeUndefined();
    expect(row.plaintext).toBeUndefined();
  });
});

describe('VC-2.4b pickup code access', () => {
  it('does not return the code to an unauthorized owner session', async () => {
    vi.mocked(verifyAdminSession).mockResolvedValueOnce({
      success: false,
      error: 'Unauthorized',
    } as never);

    const res = await getOrderPickupCode(ORDER);
    expect(res.success).toBe(false);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('never returns the code from the rider verification action', async () => {
    mocks.codeRowSingle.mockResolvedValue({
      data: {
        code_hash: hashPickupOtp('123456', ORDER),
        closed_at: null,
        attempts: 0,
        locked_until: null,
      },
      error: null,
    });
    mocks.rpc.mockResolvedValue({
      data: [{ order_id: ORDER, dispatched: true }],
      error: null,
    });

    const res = await verifyRiderPickupCode('rider-tok', ORDER, RIDER, '123456');
    expect(res.success).toBe(true);
    expect(JSON.stringify(res)).not.toContain('123456');
  });
});
