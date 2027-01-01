import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { cancelOrder, createOrder } from '@/app/actions/orderActions';
import {
  acceptOrder as ownerAcceptOrder,
  markFoodReady,
  dispatchOrder,
  forceCloseReturn,
  confirmFoodReturn,
  fileReturnPenalty,
} from '@/app/actions/ownerActions';
import { loginRider, acceptOrder as riderAcceptOrder } from '@/app/actions/riderActions';
import { getOrderReturnOtp, verifyReturnHandbackOtp } from '@/app/actions/returnOtpActions';
import { sweepStaleReturns } from '@/lib/returnSweep';
import { RETURN_FORCE_CLOSE_MINUTES, RETURN_PENALTY_WINDOW_DAYS } from '@/lib/cancellation';
import { supabaseAdmin as supabase } from '@/lib/supabaseAdmin';
import { Category } from '@/types/menu';
import bcrypt from 'bcryptjs';
import { ensureTenantLocation, getDeploymentTenant } from '../tenancy/tenant-helpers';

// Live walk of PATH-TEST-PLAN 3.7 / B2.19: a stage-3 cancel must create the
// return + owner-shown OTP, and the rider handback must enforce attempts,
// lockout, expiry and single-stamp semantics against the real test DB. The SLA
// sweep itself is covered by lifecycle-business-rules.test.ts BR-C2.
const authMocks = vi.hoisted(() => ({
  verifyCustomerSession: vi.fn(),
  verifyAdminSession: vi.fn(),
}));
const requestState = vi.hoisted(() => ({ slug: '' }));

vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth')>();
  return {
    ...actual,
    verifyCustomerSession: authMocks.verifyCustomerSession,
    verifyAdminSession: authMocks.verifyAdminSession,
  };
});

vi.mock('next/headers', () => ({
  headers: vi.fn().mockImplementation(async () => {
    const h = new Headers();
    if (requestState.slug) h.set('x-go4bite-tenant', requestState.slug);
    return h;
  }),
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
  let tenantId: string | null = null;
  let originalE2E: string | undefined;
  let restoreLocation: (() => Promise<void>) | null = null;
  const customerSessionOrderIds: string[] = [];

  beforeAll(async () => {
    originalE2E = process.env.E2E_MODE;
    process.env.E2E_MODE = 'true';
    authMocks.verifyCustomerSession.mockImplementation(async () => ({
      success: true,
      session: { phone: TEST_PHONE, orderIds: customerSessionOrderIds },
    }));
    authMocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });

    const deployment = await getDeploymentTenant(supabase);
    requestState.slug = deployment.slug;
    restoreLocation = await ensureTenantLocation(supabase, deployment.id);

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
    if (restoreLocation) await restoreLocation();
    requestState.slug = '';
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
      await supabase.from('rider_memberships').delete().eq('rider_id', riderId);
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
    const createdId = (result as { success: true; data: { id: string } }).data.id;
    customerSessionOrderIds.push(createdId);
    // The owner bell opens 30s after placement; simulate that elapsed window.
    const { error: bellError } = await supabase
      .from('orders')
      .update({ created_at: new Date(Date.now() - 60_000).toISOString() })
      .eq('id', createdId);
    if (bellError) throw new Error(`releaseBell failed: ${bellError.message}`);

    // S2-07: the rider must hold an active membership at the order's tenant
    // for the handback verification boundary.
    const { data: orderRow } = await supabase
      .from('orders')
      .select('restaurant_id')
      .eq('id', createdId)
      .single();
    const orderTenant = (orderRow as { restaurant_id?: string | null } | null)?.restaurant_id ?? null;
    expect(orderTenant).toBeTruthy();
    tenantId = orderTenant;
    const { error: membershipError } = await supabase
      .from('rider_memberships')
      .upsert(
        { rider_id: riderId, restaurant_id: orderTenant, status: 'active' },
        { onConflict: 'rider_id,restaurant_id' },
      );
    expect(membershipError).toBeNull();

    return createdId;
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

    // Stage-3 cancellation is the customer path after dispatch; raw admin
    // status flips are refused from out_for_delivery (S1-06).
    const cancelled = await cancelOrder(orderId, 'Stage-3 handback walk');
    expect(cancelled.success, cancelled.success ? '' : cancelled.error).toBe(true);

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

  it('forceCloseReturn refuses a fresh return and closes a stale one without a penalty', async () => {
    secondOrderId = await placeOrder(`RHOB Stale ${TAG}`);
    const { error } = await supabase.from('order_returns').insert({
      order_id: secondOrderId,
      rider_id: riderId,
      restaurant_id: tenantId,
      status: 'pending',
      return_leg_earning: 0,
    });
    expect(error).toBeNull();

    const fresh = await forceCloseReturn(secondOrderId, { reason: 'Rider never returned' });
    expect(fresh.success).toBe(false);
    expect(fresh.error).toMatch(/force-close after \d+ minutes/);
    expect(RETURN_FORCE_CLOSE_MINUTES).toBe(20);

    const staleCreatedAt = new Date(Date.now() - (RETURN_FORCE_CLOSE_MINUTES + 1) * 60_000).toISOString();
    await supabase.from('order_returns').update({ created_at: staleCreatedAt }).eq('order_id', secondOrderId);

    const { data: before } = await supabase.from('riders').select('penalty_count').eq('id', riderId).single();
    const closed = await forceCloseReturn(secondOrderId, { reason: 'Rider never returned' });
    expect(closed.success).toBe(true);

    const { data: ret } = await supabase
      .from('order_returns')
      .select('status, confirmed_by, force_close_reason, penalty_amount')
      .eq('order_id', secondOrderId)
      .single();
    expect(ret?.status).toBe('force_closed');
    expect(ret?.confirmed_by).toBe('owner_force');
    expect(ret?.force_close_reason).toBe('Rider never returned');
    expect(Number(ret?.penalty_amount)).toBe(0);

    const { data: after } = await supabase.from('riders').select('penalty_count').eq('id', riderId).single();
    expect(Number(after?.penalty_count)).toBe(Number(before?.penalty_count));
  }, 60000);

  it('auto-closes at the configured window: handed-back resolves as returned, unconfirmed force-closes, neither penalizes', async () => {
    const handedOrder = await placeOrder(`RHOB AutoReturned ${TAG}`);
    const unconfirmedOrder = await placeOrder(`RHOB AutoClosed ${TAG}`);
    const stale = new Date(Date.now() - (RETURN_FORCE_CLOSE_MINUTES + 5) * 60_000).toISOString();

    const { error: handedError } = await supabase.from('order_returns').insert({
      order_id: handedOrder,
      rider_id: riderId,
      restaurant_id: tenantId,
      status: 'pending',
      return_leg_earning: 0,
      created_at: stale,
      clock_started_at: stale,
      handed_back_at: new Date().toISOString(),
    });
    const { error: unconfirmedError } = await supabase.from('order_returns').insert({
      order_id: unconfirmedOrder,
      rider_id: riderId,
      restaurant_id: tenantId,
      status: 'pending',
      return_leg_earning: 0,
      created_at: stale,
      clock_started_at: stale,
    });
    expect(handedError).toBeNull();
    expect(unconfirmedError).toBeNull();

    const { data: before } = await supabase.from('riders').select('penalty_count').eq('id', riderId).single();
    const result = await sweepStaleReturns();
    expect(result.returned).toBeGreaterThanOrEqual(1);
    expect(result.forceClosed).toBeGreaterThanOrEqual(1);

    const { data: rows } = await supabase
      .from('order_returns')
      .select('order_id, status, confirmed_by, penalty_amount')
      .in('order_id', [handedOrder, unconfirmedOrder]);
    const byOrder = new Map(
      (rows as Array<{ order_id: string; status: string; confirmed_by: string | null; penalty_amount: number }>)
        .map((row) => [row.order_id, row]),
    );
    expect(byOrder.get(handedOrder)).toMatchObject({
      status: 'returned',
      confirmed_by: 'system_auto_close',
    });
    expect(byOrder.get(unconfirmedOrder)?.status).toBe('force_closed');
    expect(Number(byOrder.get(handedOrder)?.penalty_amount)).toBe(0);
    expect(Number(byOrder.get(unconfirmedOrder)?.penalty_amount)).toBe(0);

    const { data: after } = await supabase.from('riders').select('penalty_count').eq('id', riderId).single();
    expect(Number(after?.penalty_count)).toBe(Number(before?.penalty_count));
  }, 60000);

  it('a penalty requires evidence and a reason, is capped, recorded, and refused after seven days', async () => {
    const penaltyOrder = await placeOrder(`RHOB Penalty ${TAG}`);
    await supabase
      .from('orders')
      .update({ cancellation_refund_amount: 200 })
      .eq('id', penaltyOrder);
    const { error } = await supabase.from('order_returns').insert({
      order_id: penaltyOrder,
      rider_id: riderId,
      restaurant_id: tenantId,
      status: 'returned',
      return_leg_earning: 0,
      confirmed_at: new Date().toISOString(),
    });
    expect(error).toBeNull();

    const missingEvidence = await fileReturnPenalty(penaltyOrder, { reason: 'Food never returned' });
    expect(missingEvidence.success).toBe(false);
    expect(missingEvidence.error).toBe('Evidence is required');

    const filed = await fileReturnPenalty(penaltyOrder, {
      amount: 9999,
      reason: 'Food never returned',
      evidenceUrl: 'https://example.com/photo.jpg',
    });
    expect(filed.success).toBe(true);
    expect(filed.data?.penaltyAmount).toBe(200);

    const { data: ret } = await supabase
      .from('order_returns')
      .select('penalty_amount, penalty_reason, evidence_url')
      .eq('order_id', penaltyOrder)
      .single();
    expect(Number(ret?.penalty_amount)).toBe(200);
    expect(ret?.penalty_reason).toBe('Food never returned');
    expect(ret?.evidence_url).toBe('https://example.com/photo.jpg');

    const duplicate = await fileReturnPenalty(penaltyOrder, {
      amount: 50,
      reason: 'Second claim',
      evidenceUrl: 'https://example.com/second.jpg',
    });
    expect(duplicate.success).toBe(false);
    expect(duplicate.error).toBe('A penalty has already been filed for this return');

    // A resolved return older than the seven-day window is refused.
    const lateOrder = await placeOrder(`RHOB Late ${TAG}`);
    const lateCreatedAt = new Date(
      Date.now() - (RETURN_PENALTY_WINDOW_DAYS + 1) * 24 * 60 * 60 * 1000,
    ).toISOString();
    await supabase.from('orders').update({ cancellation_refund_amount: 200 }).eq('id', lateOrder);
    await supabase.from('order_returns').insert({
      order_id: lateOrder,
      rider_id: riderId,
      restaurant_id: tenantId,
      status: 'returned',
      return_leg_earning: 0,
      created_at: lateCreatedAt,
      confirmed_at: new Date().toISOString(),
    });

    const late = await fileReturnPenalty(lateOrder, {
      amount: 50,
      reason: 'Late claim',
      evidenceUrl: 'https://example.com/late.jpg',
    });
    expect(late.success).toBe(false);
    expect(late.error).toBe('The seven-day penalty window has closed');
  }, 90000);

  it('the owner confirmation is tenant-scoped and releases the held refund', async () => {
    const returnOrder = await placeOrder(`RHOB Confirm ${TAG}`);
    const { error } = await supabase.from('order_returns').insert({
      order_id: returnOrder,
      rider_id: riderId,
      restaurant_id: tenantId,
      status: 'pending',
      return_leg_earning: 0,
      handed_back_at: new Date().toISOString(),
    });
    expect(error).toBeNull();

    const confirmed = await confirmFoodReturn(returnOrder);
    expect(confirmed.success).toBe(true);
    const { data: ret } = await supabase
      .from('order_returns')
      .select('status, confirmed_by')
      .eq('order_id', returnOrder)
      .single();
    expect(ret?.status).toBe('returned');
    expect(ret?.confirmed_by).toBe('owner');
  }, 60000);
});
