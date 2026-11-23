import dotenv from 'dotenv';
import type { OrderInput } from '@/app/actions/orderActions';
dotenv.config();

/**
 * Live-license test helpers. Every suite runs against the real central
 * Supabase project and must only ever flip `test-drill-resto`.
 */

export const DRILL_ID = 'test-drill-resto';

/**
 * Live central-license suites need all three values. When absent (local box,
 * CI without the license secrets) the suites skip explicitly instead of
 * failing in beforeEach — same contract as trial-lifecycle.drill.test.ts.
 */
export const isCentralLicenseConfigured = Boolean(
  process.env.NEXT_PUBLIC_LICENSE_URL &&
    process.env.NEXT_PUBLIC_LICENSE_ANON_KEY &&
    process.env.CENTRAL_SUPABASE_SERVICE_ROLE_KEY
);

export interface SeedRow {
  active: boolean;
  plan_expiry: string | null;
  plan_id?: string | null;
  included_orders?: number | null;
  overage_rate?: number | null;
  price_locked?: boolean | null;
}

export function daysFromToday(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

export const yesterday = (): string => daysFromToday(-1);
export const tomorrow = (): string => daysFromToday(1);
export const tenDaysAgo = (): string => daysFromToday(-10);

function serviceEnv(): { base: string; key: string } {
  const base = process.env.NEXT_PUBLIC_LICENSE_URL;
  const key = process.env.CENTRAL_SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !key) throw new Error('Missing CENTRAL_SUPABASE_SERVICE_ROLE_KEY or NEXT_PUBLIC_LICENSE_URL for seed');
  return { base, key };
}

export async function seedCentralRow(row: SeedRow): Promise<void> {
  const { base, key } = serviceEnv();
  const res = await fetch(`${base}/rest/v1/restaurants?restaurant_id=eq.${DRILL_ID}`, {
    method: 'PATCH',
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: JSON.stringify(row),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`seedCentralRow PATCH failed ${res.status} ${txt}`);
  }
}

export async function readTestRow(): Promise<Record<string, unknown> | null> {
  const { base, key } = serviceEnv();
  const res = await fetch(
    `${base}/rest/v1/restaurants?restaurant_id=eq.${DRILL_ID}&select=*`,
    { headers: { apikey: key, Authorization: `Bearer ${key}` } }
  );
  if (!res.ok) throw new Error(`readTestRow failed ${res.status}`);
  const rows = (await res.json()) as Record<string, unknown>[];
  return rows[0] ?? null;
}

/** Healthy drill state matching the license sad-path fixture expectations. */
export async function restoreTestRow(): Promise<void> {
  await seedCentralRow({
    active: true,
    plan_expiry: tomorrow(),
    plan_id: 'starter',
    included_orders: 1,
    overage_rate: 2.5,
    price_locked: false,
  });
}

export function anonCentralFetch(path: string, init?: RequestInit): Promise<Response> {
  const base = process.env.NEXT_PUBLIC_LICENSE_URL;
  const key = process.env.NEXT_PUBLIC_LICENSE_ANON_KEY;
  if (!base || !key) throw new Error('Missing NEXT_PUBLIC_LICENSE_URL or NEXT_PUBLIC_LICENSE_ANON_KEY');
  return fetch(`${base}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
}

export const validCodInput: OrderInput = {
  customer_name: 'Drill User',
  customer_phone: '9876543210',
  delivery_address: '123 Drill Street, Test City',
  payment_method: 'cod',
  items: [{ id: 'item1', name: 'Pizza', price: 200, quantity: 2 } as unknown as OrderInput['items'][number]],
  total_amount: 400,
  lat: 24.79,
  lng: 85.01,
} as unknown as OrderInput;

/**
 * Counts this IST billing month's non-deleted orders, overall and
 * cancelled-only, straight from the clone DB.
 */
export async function countOrdersThisMonth(): Promise<{ all: number; cancelled: number }> {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_SECRET_KEY;
  if (!base || !key) throw new Error('Missing Supabase env for order count');

  const { getIstBillingMonthStart } = await import('@/lib/plans');
  const since = encodeURIComponent(getIstBillingMonthStart());
  const headers = { apikey: key, Authorization: `Bearer ${key}`, Prefer: 'count=exact' };

  async function countOf(filter: string): Promise<number> {
    const res = await fetch(
      `${base}/rest/v1/orders?select=id&created_at=gte.${since}&deleted_at=is.null${filter}&limit=1`,
      { headers }
    );
    if (!res.ok) throw new Error(`order count failed ${res.status}`);
    const total = (res.headers.get('content-range') ?? '').split('/')[1];
    return total ? parseInt(total, 10) : 0;
  }

  return { all: await countOf(''), cancelled: await countOf('&order_status=eq.cancelled') };
}
