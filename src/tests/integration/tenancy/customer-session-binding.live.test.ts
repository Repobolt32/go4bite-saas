// @vitest-environment node
/**
 * S4-05 — customer session tenant claim (live, two tenants).
 *
 * Runs only against a throwaway Supabase configured through
 * NEXT_PUBLIC_SUPABASE_URL + a service key; skipped when no database is
 * configured. The real customer sign/verify path runs (this suite does NOT
 * mock `@/lib/auth`), so the assertions cover the JWT claim, the path-tenant
 * assertion, the order-id capability, and the phone-verification semantics.
 *
 * Both restaurants hold orders for the same phone in every isolation case, so
 * a verification that ignored the tenant claim would fail here.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

import { createOrder } from '@/app/actions/orderActions';
import { getOrderById, getRecentOrdersForSession } from '@/app/actions/trackActions';
import { requestRecoveryOtp, verifyRecoveryOtp } from '@/app/actions/recoveryActions';
import { verifyCustomerSession } from '@/lib/auth';
import { JWT_ISSUER, ROLE_AUDIENCE, getRoleSecret } from '@/lib/jwtSecrets';
import { jwtVerify } from 'jose';
import {
  isDBConfigured,
  makeAdmin,
  provisionTenant,
  seedCatalog,
  tenantTag,
} from './tenant-helpers';

const harness = vi.hoisted(() => ({
  slug: '',
  ip: '198.51.100.20',
  jar: new Map<string, { value: string; options?: Record<string, unknown> }>(),
  setLog: [] as Array<{ name: string; value: string; options?: Record<string, unknown> }>,
  sent: [] as Array<{ phoneE164: string; code: string }>,
}));

vi.mock('next/headers', () => ({
  headers: async () => {
    const h = new Headers({ 'x-real-ip': harness.ip });
    if (harness.slug) h.set('x-go4bite-tenant', harness.slug);
    return h;
  },
  cookies: async () => ({
    get: (name: string) => {
      const entry = harness.jar.get(name);
      return entry ? { name, value: entry.value } : undefined;
    },
    set: (name: string, value: string, options?: Record<string, unknown>) => {
      harness.jar.set(name, { value, options });
      harness.setLog.push({ name, value, options });
    },
    delete: (name: string) => harness.jar.delete(name),
  }),
}));

vi.mock('next/cache', () => ({
  revalidatePath: () => {},
  unstable_cache: (fn: unknown) => fn,
}));

vi.mock('@/lib/whatsapp', () => ({
  sendWhatsAppOtp: async (phoneE164: string, code: string) => {
    harness.sent.push({ phoneE164, code });
    return { status: 'sent', messageId: `wamid.test.${harness.sent.length}` };
  },
}));

// The billing target here is the customer session, not Google Routes. Stub the
// third-party route provider at its module boundary (prior art: the Razorpay
// fake in a-vs-b-isolation); the real actions, JWT, and DB reads still run.
vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: async () => ({
    distanceKm: 3.2,
    durationSeconds: 600,
    polyline: null,
  }),
  getGoogleMapsRouteDataForAddress: async () => ({
    distanceKm: 3.2,
    durationSeconds: 600,
    polyline: null,
  }),
}));

const ENV_KEYS = [
  'TRUST_PROXY',
  'RECOVERY_OTP_ENABLED',
  'RECOVERY_OTP_SECRET',
  'RECOVERY_PHONE_COUNTRY_CODE',
  'RECOVERY_OTP_TTL_SECONDS',
  'RECOVERY_OTP_MAX_ATTEMPTS',
  'RECOVERY_SESSION_TTL_SECONDS',
  'RECOVERY_LOOKBACK_ORDERS',
  'RECOVERY_LOOKBACK_DAYS',
  'NEXT_PUBLIC_ENABLE_COD',
] as const;

const TEST_OTP_SECRET = 'integration-test-customer-tenant-secret-32chars!';
const ORDER_SUMMARY_COLUMNS = 'id, restaurant_id';

describe.skipIf(!isDBConfigured)(
  'S4-05 customer session tenant binding (live — requires NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SECRET_KEY)',
  () => {
    const tag = tenantTag();
    const slugA = `zz-s405-a-${tag}`;
    const slugB = `zz-s405-b-${tag}`;
    const checkoutPhone = `9${Date.now().toString().slice(-9)}`;
    const recoveryPhoneA = `8${(Number(Date.now().toString().slice(-9)) + 1) % 1_000_000_000}`;
    const recoveryPhoneB = `7${(Number(Date.now().toString().slice(-9)) + 2) % 1_000_000_000}`;

    let admin: SupabaseClient;
    let tenantA = '';
    let tenantB = '';
    const seededOrderIds: string[] = [];
    const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};

    function asTenantPath(slug: string): void {
      harness.slug = slug;
    }

    function resetCookies(): void {
      harness.jar.clear();
      harness.setLog.length = 0;
    }

    async function seedOrder(
      restaurantId: string,
      phoneLocal: string,
      label: string
    ): Promise<string> {
      const { data, error } = await admin
        .from('orders')
        .insert({
          restaurant_id: restaurantId,
          customer_name: `${tag}-${label}`,
          customer_phone: phoneLocal,
          delivery_address: '100 Customer Binding Lane, Test City',
          payment_method: 'cod',
          payment_status: 'pending',
          order_status: 'created',
          total_amount: 240,
          delivery_fee: 30,
          discount_amount: 0,
          rider_earning: 0,
          distance_km: 1.5,
          lat: 0,
          lng: 0,
          friendly_id: `${tag}-${label}`,
          items: [{ name: 'Customer Binding Meal', quantity: 1, price: 210 }],
        })
        .select('id')
        .single();

      if (error || !data) {
        throw new Error(`Failed to seed order (${label}): ${error?.message ?? 'unknown'}`);
      }
      seededOrderIds.push(data.id);
      return data.id;
    }

    async function issueCode(slug: string, phoneLocal: string): Promise<string> {
      asTenantPath(slug);
      const res = await requestRecoveryOtp(phoneLocal);
      expect(res).toEqual({ success: true });
      const sent = harness.sent.at(-1);
      expect(sent).toBeDefined();
      return sent!.code;
    }

    async function decodeCustomerCookie(): Promise<Record<string, unknown>> {
      const entry = harness.jar.get('customer_session');
      expect(entry).toBeDefined();
      const { payload } = await jwtVerify(entry!.value, getRoleSecret('customer'), {
        algorithms: ['HS256'],
        issuer: JWT_ISSUER,
        audience: ROLE_AUDIENCE.customer,
      });
      return payload as Record<string, unknown>;
    }

    function checkoutInput(item: { id: string; name: string; price: number }) {
      return {
        customer_name: `S4-05 ${tag}`,
        customer_phone: checkoutPhone,
        delivery_address: 'S4-05 checkout address',
        payment_method: 'cod' as const,
        items: [
          {
            id: item.id,
            name: item.name,
            price: Number(item.price),
            category: 'Main Course' as never,
            tags: [],
            is_available: true,
            quantity: 1,
          },
        ],
        total_amount: Number(item.price),
        lat: 24.79,
        lng: 85.01,
        idempotency_key: `s405-${tag}`,
      };
    }

    beforeAll(async () => {
      for (const key of ENV_KEYS) {
        savedEnv[key] = process.env[key];
        delete process.env[key];
      }
      process.env.TRUST_PROXY = '1';
      process.env.RECOVERY_OTP_ENABLED = 'true';
      process.env.RECOVERY_OTP_SECRET = TEST_OTP_SECRET;
      process.env.NEXT_PUBLIC_ENABLE_COD = 'true';

      admin = makeAdmin();
      tenantA = await provisionTenant(admin, slugA, `S4-05 A ${tag}`);
      tenantB = await provisionTenant(admin, slugB, `S4-05 B ${tag}`);

      // Checkout prices the delivery leg from the restaurant's stored
      // coordinates, so both tenants need a real location.
      const { error: locationError } = await admin
        .from('restaurants')
        .update({ latitude: 24.79, longitude: 85.01 })
        .in('id', [tenantA, tenantB]);
      if (locationError) {
        throw new Error(`restaurant location seed failed: ${locationError.message}`);
      }
    });

    afterAll(async () => {
      for (const key of ENV_KEYS) {
        if (savedEnv[key] !== undefined) process.env[key] = savedEnv[key];
        else delete process.env[key];
      }

      if (seededOrderIds.length > 0) {
        await admin.from('orders').delete().in('id', seededOrderIds.splice(0));
      }
      if (tenantA || tenantB) {
        await admin
          .from('recovery_otps')
          .delete()
          .in('restaurant_id', [tenantA, tenantB].filter(Boolean));
      }
      if (tenantA) await admin.from('restaurants').delete().eq('id', tenantA);
      if (tenantB) await admin.from('restaurants').delete().eq('id', tenantB);
    });

    beforeEach(async () => {
      resetCookies();
      harness.sent.length = 0;
      harness.slug = '';
      harness.ip = `198.51.100.${20 + Math.floor(Math.random() * 200)}`;
      if (seededOrderIds.length > 0) {
        await admin.from('orders').delete().in('id', seededOrderIds.splice(0));
      }
      if (tenantA || tenantB) {
        await admin
          .from('recovery_otps')
          .delete()
          .in('restaurant_id', [tenantA, tenantB].filter(Boolean));
      }
    });

    it('checkout at the path tenant mints a tenant-bound session that tracks its own order and is rejected at the other restaurant', async () => {
      const seededA = await seedCatalog(admin, tenantA, `${tag} A`);
      const item = await admin
        .from('menu_items')
        .select('id, name, price')
        .eq('id', seededA.itemId)
        .single();
      expect(item.error).toBeNull();

      asTenantPath(slugA);
      const created = await createOrder(checkoutInput(item.data!));
      expect(created.success, JSON.stringify(created)).toBe(true);
      if (!created.success) throw new Error(created.error);
      const orderId = created.data!.id;
      seededOrderIds.push(orderId);

      // The checkout write went to the path tenant.
      const { data: orderRow, error: orderError } = await admin
        .from('orders')
        .select(ORDER_SUMMARY_COLUMNS)
        .eq('id', orderId)
        .single();
      expect(orderError).toBeNull();
      expect((orderRow as { restaurant_id: string }).restaurant_id).toBe(tenantA);

      // The customer is signed in without logging in again: the minted cookie
      // carries the restaurant claim and verifies on the same path.
      const payload = await decodeCustomerCookie();
      expect(payload.restaurant_id).toBe(tenantA);
      expect(payload.orderIds).toContain(orderId);

      const ownSession = await verifyCustomerSession();
      expect(ownSession.success).toBe(true);
      expect(ownSession.session?.tenantId).toBe(tenantA);
      expect(ownSession.session?.orderIds).toContain(orderId);

      const recent = await getRecentOrdersForSession();
      expect(recent.map((o) => o.id)).toContain(orderId);

      const tracked = await getOrderById(orderId);
      expect(tracked.success).toBe(true);
      if (tracked.success) expect(tracked.order.restaurant_id).toBe(tenantA);

      // The same cookie on the other restaurant's path is not a session at all.
      asTenantPath(slugB);
      const crossSession = await verifyCustomerSession();
      expect(crossSession.success).toBe(false);

      const crossTrack = await getOrderById(orderId);
      expect(crossTrack).toEqual({ success: false, reason: 'not_found' });

      // Back at the minting restaurant the capability still works. The read
      // returns the DB payload, not a mocked shape.
      asTenantPath(slugA);
      const restored = await verifyCustomerSession();
      expect(restored.success).toBe(true);
      expect(restored.session?.tenantId).toBe(tenantA);
    }, 30000);

    it('phone recovery at one restaurant mints a tenant-bound session and never exposes the other restaurant orders', async () => {
      const a1 = await seedOrder(tenantA, recoveryPhoneA, 'A1');
      const a2 = await seedOrder(tenantA, recoveryPhoneA, 'A2');
      const b1 = await seedOrder(tenantB, recoveryPhoneA, 'B1');

      const code = await issueCode(slugA, recoveryPhoneA);
      const verified = await verifyRecoveryOtp(recoveryPhoneA, code);
      expect(verified.success).toBe(true);

      const returnedIds = (verified.data ?? []).map((o) => o.id).sort();
      expect(returnedIds).toEqual([a1, a2].sort());
      expect(returnedIds).not.toContain(b1);

      const payload = await decodeCustomerCookie();
      expect(payload.restaurant_id).toBe(tenantA);
      expect(payload.phone_verified).toBe(true);

      // The recovered session tracks only the restaurant where recovery ran.
      const ownSession = await verifyCustomerSession();
      expect(ownSession.success).toBe(true);
      expect(ownSession.session?.tenantId).toBe(tenantA);
      expect(ownSession.session?.phoneVerified).toBe(true);
      expect([...(ownSession.session?.orderIds ?? [])].sort()).toEqual([a1, a2].sort());

      // On the other restaurant's path the recovered cookie is rejected; its
      // order capability never spans tenants.
      asTenantPath(slugB);
      expect((await verifyCustomerSession()).success).toBe(false);
      expect(await getOrderById(a1)).toEqual({ success: false, reason: 'not_found' });

      // Recovery at B is independently bound to B and cannot read A orders.
      const codeB = await issueCode(slugB, recoveryPhoneA);
      const verifiedB = await verifyRecoveryOtp(recoveryPhoneA, codeB);
      expect(verifiedB.success).toBe(true);
      expect((verifiedB.data ?? []).map((o) => o.id)).toEqual([b1]);

      const sessionB = await verifyCustomerSession();
      expect(sessionB.success).toBe(true);
      expect(sessionB.session?.tenantId).toBe(tenantB);

      asTenantPath(slugA);
      expect((await verifyCustomerSession()).success).toBe(false);
    }, 30000);

    it('a checkout session minted at one restaurant is rejected at the other even when the other restaurant has the same phone', async () => {
      const seededB = await seedCatalog(admin, tenantB, `${tag} B`);
      const item = await admin
        .from('menu_items')
        .select('id, name, price')
        .eq('id', seededB.itemId)
        .single();
      expect(item.error).toBeNull();

      // Same phone on both storefronts: tenant binding, not phone, decides.
      const orderA = await seedOrder(tenantA, recoveryPhoneB, 'CA');

      asTenantPath(slugB);
      const created = await createOrder({
        ...checkoutInput(item.data!),
        customer_phone: recoveryPhoneB,
        idempotency_key: `s405-b-${tag}`,
      });
      expect(created.success, JSON.stringify(created)).toBe(true);
      if (!created.success) throw new Error(created.error);
      seededOrderIds.push(created.data!.id);

      const payload = await decodeCustomerCookie();
      expect(payload.restaurant_id).toBe(tenantB);
      // The B checkout capability does not inherit A's order ids.
      expect(payload.orderIds).not.toContain(orderA);
      expect(payload.orderIds).toContain(created.data!.id);

      expect((await getOrderById(orderA))).toEqual({ success: false, reason: 'not_found' });
      expect((await getOrderById(created.data!.id)).success).toBe(true);

      asTenantPath(slugA);
      expect((await verifyCustomerSession()).success).toBe(false);
    }, 30000);
  }
);
