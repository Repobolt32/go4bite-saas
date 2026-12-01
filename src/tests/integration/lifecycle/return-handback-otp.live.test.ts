import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createOrder } from '@/app/actions/orderActions';
import {
  acceptOrder as ownerAcceptOrder,
  markFoodReady,
  dispatchOrder,
  forceCloseReturn,
} from '@/app/actions/ownerActions';
import { updateOrderStatus } from '@/app/actions/adminActions';
import { loginRider, acceptOrder as riderAcceptOrder } from '@/app/actions/riderActions';
import { getOrderReturnOtp, verifyReturnHandbackOtp } from '@/app/actions/returnOtpActions';
import { supabaseAdmin as supabase } from '@/lib/supabaseAdmin';
import { Category } from '@/types/menu';
import bcrypt from 'bcryptjs';

// Live walk of PATH-TEST-PLAN 3.7 / B2.19: a stage-3 cancel must create the
// return + owner-shown OTP, and the rider handback must enforce attempts,
// lockout, expiry and single-stamp semantics against the real test DB. The SLA
// sweep itself is covered by lifecycle-business-rules.test.ts BR-C2.
const authMocks = vi.hoisted(() => ({
  verifyCustomerSession: vi.fn(),
  verifyAdminSession: vi.fn(),
}));

vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth')>();
  return {
    ...actual,
    verifyCustomerSession: authMocks.verifyCustomerSession,
    verifyAdminSession: authMocks.verifyAdminSession,
  };
});

vi.mock('next/headers', () => ({
  headers: vi.fn().mockResolvedValue(new Headers()),
  cookies: vi.fn().mockResolvedValue({
    set: vi.fn(),
    get: vi.fn().mockImplementation((name: string) => {
      if (name === 'admin_session') return { value: 'mock-admin-token' };
      return undefined;
    }),
    delete: vi.fn(),
  }),
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  unstable_cache: (fn: unknown) => fn,
}));

const TAG = `rhob${Date.now().toString(36)}`;
const TEST_PHONE = String(9700000000 + (Date.now() % 100000000));
const RIDER_PHONE = `RHOB-${TAG}`;
const RIDER_PASSWORD = 'rhob-test-pass-123';

describe('return handback OTP (live)', () => {
  let orderId: string | null = null;
  let secondOrderId: string | null = null;
  let riderId: string | null = null;
  let riderToken = '';
  let otpCode = '';
  let handedBackAt: string | null = null;
  let originalE2E: string | undefined;

  beforeAll(async () => {
    originalE2E = process.env.E2E_MODE;
    process.env.E2E_MODE = 'true';
    authMocks.verifyCustomerSession.mockResolvedValue({
      success: true,
      session: { phone: TEST_PHONE, orderIds: [] },
    });
    authMocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });

    const { data: riders, error } = await supabase
      .from('riders')
      .insert({
        name: RIDER_PHONE,
        phone: RIDER_PHONE,
        username: TAG.toLowerCase(),
        password_hash: await bcrypt.hash(RIDER_PASSWORD, 10),
        is_active: true,
        is_online: true,
      })
      .select('id')
      .single();
    if (error || !riders) throw new Error(`Failed to mint temp rider: ${error?.message}`);
    riderId = riders.id as string;
  });

  afterAll(async () => {
    process.env.E2E_MODE = originalE2E;
    const ids = [orderId, secondOrderId].filter(Boolean) as string[];
    for (const id of ids) {
      await supabase.from('order_return_otps').delete().eq('order_id', id);
      await supabase.from('order_returns').delete().eq('order_id', id);
      await supabase.from('order_pickup_codes').delete().eq('order_id', id);
      await supabase.from('order_pickup_otps').delete().eq('order_id', id);
      await supabase.from('order_items').delete().eq('order_id', id);
      await supabase.from('orders').delete().eq('id', id);
    }
    if (riderId) {
      await supabase.from('rider_settlements').delete().eq('rider_id', riderId);
      await supabase.from('rider_locations').delete().eq('rider_id', riderId);
      await supabase.from('riders').delete().eq('id', riderId);
    }
  });

  async function placeOrder(name: string): Promise<string> {
    const { data: menuItem, error } = await supabase
      .from('menu_items')
      .select('id')
      .eq('is_available', true)
      .order('price', { ascending: true })
      .limit(1)
      .single();
    if (error || !menuItem) throw new Error(`No available menu item: ${error?.message}`);

    const result = await createOrder({
      customer_name: name,
      customer_phone: TEST_PHONE,
      delivery_address: 'Return Walk Street, Test City',
      payment_method: 'cod',
      items: [{
        id: menuItem.id,
        name: 'Return Walk Item',
        price: 1,
        category: 'Main Course' as Category,
        tags: [],
        is_available: true,
        quantity: 1,
      }],
      total_amount: 1,
      lat: 24.79,
      lng: 85.01,
    });
    expect(result.success).toBe(true);
    return (result as { success: true; data: { id: string } }).data.id;
  }

  function wrongCode(): string {
    return otpCode === '0000' ? '1111' : '0000';
  }

  it('stage-3 cancel creates a pending return and a displayable owner OTP', async () => {
    orderId = await placeOrder(`RHOB Customer ${TAG}`);

    expect((await ownerAcceptOrder(orderId)).success).toBe(true);
    expect((await markFoodReady(orderId)).success).toBe(true);

    const login = await loginRider(RIDER_PHONE, RIDER_PASSWORD);
    expect(login.success).toBe(true);
    riderToken = (login as { success: true; token: string }).token;

    const accepted = await riderAcceptOrder(riderToken, orderId, riderId as string);
    expect(accepted.success).toBe(true);
    expect((await dispatchOrder(orderId)).success).toBe(true);

    const cancelled = await updateOrderStatus(orderId, 'cancelled', 'Stage-3 handback walk');
    expect(cancelled.success).toBe(true);

    const { data: ret } = await supabase
      .from('order_returns')
      .select('status, handed_back_at, return_leg_earning, rider_id')
      .eq('order_id', orderId)
      .single();
    expect(ret?.status).toBe('pending');
    expect(ret?.handed_back_at).toBeNull();
    expect(ret?.rider_id).toBe(riderId);

    const { data: otp } = await supabase
      .from('order_return_otps')
      .select('otp_code, otp_code_enc, attempts, expires_at, locked_until')
      .eq('order_id', orderId)
      .single();
    expect(otp?.otp_code).toMatch(/^[0-9a-f]{64}$/);
    expect(otp?.otp_code_enc).toMatch(/^v1\./);
    expect(otp?.attempts).toBe(0);
    expect(otp?.locked_until).toBeNull();
    expect(new Date(otp?.expires_at as string).getTime()).toBeGreaterThan(Date.now());

    const shown = await getOrderReturnOtp(orderId);
    expect(shown.success).toBe(true);
    otpCode = shown.data?.otp ?? '';
    expect(otpCode).toMatch(/^\d{4,10}$/);
  }, 90000);

  it('wrong code increments attempts without stamping the handback', async () => {
    const result = await verifyReturnHandbackOtp(riderToken, orderId as string, wrongCode());
    expect(result.success).toBe(false);
    expect(result.error).toBe('Wrong code — check with the restaurant');

    const { data: otp } = await supabase
      .from('order_return_otps')
      .select('attempts, locked_until')
      .eq('order_id', orderId)
      .single();
    expect(otp?.attempts).toBe(1);
    expect(otp?.locked_until).toBeNull();

    const { data: ret } = await supabase
      .from('order_returns')
      .select('handed_back_at')
      .eq('order_id', orderId)
      .single();
    expect(ret?.handed_back_at).toBeNull();
  }, 30000);

  it('third wrong attempt sets a five-minute lockout and refuses the correct code', async () => {
    expect((await verifyReturnHandbackOtp(riderToken, orderId as string, wrongCode())).error)
      .toBe('Wrong code — check with the restaurant');
    expect((await verifyReturnHandbackOtp(riderToken, orderId as string, wrongCode())).error)
      .toBe('Wrong code — check with the restaurant');

    const { data: otp } = await supabase
      .from('order_return_otps')
      .select('attempts, locked_until')
      .eq('order_id', orderId)
      .single();
    expect(otp?.attempts).toBe(3);
    expect(otp?.locked_until).toBeTruthy();
    const lockMs = new Date(otp?.locked_until as string).getTime() - Date.now();
    expect(lockMs).toBeGreaterThan(4 * 60_000);

    const locked = await verifyReturnHandbackOtp(riderToken, orderId as string, otpCode);
    expect(locked.success).toBe(false);
    expect(locked.error).toBe('Too many wrong attempts — wait for the lockout to end');

    const { data: ret } = await supabase
      .from('order_returns')
      .select('handed_back_at')
      .eq('order_id', orderId)
      .single();
    expect(ret?.handed_back_at).toBeNull();
  }, 30000);

  it('expiry rejects the old code and the owner re-show rotates a usable code', async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    await supabase
      .from('order_return_otps')
      .update({ attempts: 0, locked_until: null, expires_at: past })
      .eq('order_id', orderId);

    const expired = await verifyReturnHandbackOtp(riderToken, orderId as string, otpCode);
    expect(expired.success).toBe(false);
    expect(expired.error).toBe('Code expired — ask the restaurant to show it again');

    const { data: ret } = await supabase
      .from('order_returns')
      .select('handed_back_at')
      .eq('order_id', orderId)
      .single();
    expect(ret?.handed_back_at).toBeNull();

    const shown = await getOrderReturnOtp(orderId as string);
    expect(shown.success).toBe(true);
    const fresh = shown.data?.otp as string;
    expect(fresh).toMatch(/^\d{4,10}$/);
    expect(fresh).not.toBe(otpCode);
    expect(new Date(shown.data?.expiresAt as string).getTime()).toBeGreaterThan(Date.now());
    expect(shown.data?.attempts).toBe(0);
    expect(shown.data?.lockedUntil).toBeNull();
    otpCode = fresh;

    const { data: rotated } = await supabase
      .from('order_return_otps')
      .select('otp_code, otp_code_enc')
      .eq('order_id', orderId)
      .single();
    expect(rotated?.otp_code).toMatch(/^[0-9a-f]{64}$/);
    expect(rotated?.otp_code_enc).toMatch(/^v1\./);
  }, 30000);

  it('correct code stamps handed_back_at exactly once', async () => {
    const verified = await verifyReturnHandbackOtp(riderToken, orderId as string, otpCode);
    expect(verified.success).toBe(true);

    const { data: first } = await supabase
      .from('order_returns')
      .select('status, handed_back_at')
      .eq('order_id', orderId)
      .single();
    expect(first?.status).toBe('pending');
    expect(first?.handed_back_at).toBeTruthy();
    handedBackAt = first?.handed_back_at as string;

    const repeat = await verifyReturnHandbackOtp(riderToken, orderId as string, otpCode);
    expect(repeat.success).toBe(true);

    const { data: second } = await supabase
      .from('order_returns')
      .select('handed_back_at')
      .eq('order_id', orderId)
      .single();
    expect(second?.handed_back_at).toBe(handedBackAt);
  }, 30000);

  it('forceCloseReturn refuses a fresh return and closes a stale one with a penalty', async () => {
    secondOrderId = await placeOrder(`RHOB Stale ${TAG}`);
    const { error } = await supabase.from('order_returns').insert({
      order_id: secondOrderId,
      rider_id: riderId,
      status: 'pending',
      return_leg_earning: 10,
    });
    expect(error).toBeNull();

    const fresh = await forceCloseReturn(secondOrderId, { reason: 'Rider never returned' });
    expect(fresh.success).toBe(false);
    expect(fresh.error).toMatch(/force-close after \d+ minutes/);

    const staleCreatedAt = new Date(Date.now() - 21 * 60_000).toISOString();
    await supabase.from('order_returns').update({ created_at: staleCreatedAt }).eq('order_id', secondOrderId);

    const { data: before } = await supabase.from('riders').select('penalty_count').eq('id', riderId).single();
    const closed = await forceCloseReturn(secondOrderId, { reason: 'Rider never returned' });
    expect(closed.success).toBe(true);

    const { data: ret } = await supabase
      .from('order_returns')
      .select('status, confirmed_by, force_close_reason')
      .eq('order_id', secondOrderId)
      .single();
    expect(ret?.status).toBe('force_closed');
    expect(ret?.confirmed_by).toBe('owner_force');
    expect(ret?.force_close_reason).toBe('Rider never returned');

    const { data: after } = await supabase.from('riders').select('penalty_count').eq('id', riderId).single();
    expect(Number(after?.penalty_count)).toBe(Number(before?.penalty_count) + 1);
  }, 60000);
});
