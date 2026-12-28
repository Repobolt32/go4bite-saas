import { hkdfSync } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { SignJWT } from 'jose';
import type { BrowserContext } from '@playwright/test';
import { normalizeTenantSlug } from '../../lib/tenantSlug';
import { E2E_OWNER_EMAIL } from './e2eMenuSeed';

const JWT_ISSUER = 'go4bite';
const JWT_SALT = 'go4bite-jwt-v2';

export const ADMIN_SESSION_COOKIE = '__Host-admin_session';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(supabaseUrl, supabaseKey);

function roleSecret(role: 'admin' | 'rider'): Uint8Array {
  const override = process.env[role === 'admin' ? 'JWT_ADMIN_SECRET' : 'JWT_RIDER_SECRET'];
  if (override) return new TextEncoder().encode(override);

  const base = process.env.JWT_SECRET;
  if (!base) throw new Error('JWT_SECRET is required to mint E2E session tokens');

  return new Uint8Array(
    hkdfSync(
      'sha256',
      new TextEncoder().encode(base),
      new TextEncoder().encode(JWT_SALT),
      new TextEncoder().encode(`go4bite:${role}`),
      32
    )
  );
}

/**
 * S4-11: resolve the deployment tenant the same way the proxy does (path slug)
 * and the seed fixture creates it.
 */
async function e2eTenantId(): Promise<string> {
  const legacyId = process.env.NEXT_PUBLIC_RESTO_ID?.trim();
  const slug =
    normalizeTenantSlug(process.env.E2E_TENANT_SLUG) ?? normalizeTenantSlug(legacyId);

  if (legacyId) {
    const { data } = await supabase
      .from('restaurants')
      .select('id')
      .eq('restaurant_id', legacyId)
      .maybeSingle();
    if (data?.id) return data.id as string;
  }
  if (slug) {
    const { data } = await supabase
      .from('restaurants')
      .select('id')
      .eq('slug', slug)
      .maybeSingle();
    if (data?.id) return data.id as string;
  }
  throw new Error(
    '[e2e-auth] cannot resolve the deployment tenant: set NEXT_PUBLIC_RESTO_ID or E2E_TENANT_SLUG',
  );
}

/**
 * S4-02: an admin token carries the account (`sub`), restaurant
 * (`restaurant_id`), membership epoch (`tv`), and account epoch (`atv`). The
 * retired global `admin_session_state` epoch is never read.
 */
async function adminSessionClaims(): Promise<{
  accountId: string;
  tenantId: string;
  membershipEpoch: number;
  accountTokenVersion: number;
}> {
  const tenantId = await e2eTenantId();

  const { data: account, error: accountError } = await supabase
    .from('accounts')
    .select('id, token_version, status')
    .eq('email', E2E_OWNER_EMAIL)
    .maybeSingle();
  if (accountError || !account?.id) {
    throw new Error(
      `[e2e-auth] owner account ${E2E_OWNER_EMAIL} is missing; the E2E global seed must run first`,
    );
  }
  if (account.status !== 'active') {
    throw new Error(`[e2e-auth] owner account ${E2E_OWNER_EMAIL} is not active`);
  }

  const { data: member, error: memberError } = await supabase
    .from('restaurant_members')
    .select('token_version, status')
    .eq('restaurant_id', tenantId)
    .eq('account_id', account.id)
    .maybeSingle();
  if (memberError || !member) {
    throw new Error('[e2e-auth] the E2E owner has no membership at the deployment tenant');
  }
  if (member.status !== 'active') {
    throw new Error('[e2e-auth] the E2E owner membership is not active');
  }

  return {
    accountId: account.id as string,
    tenantId,
    membershipEpoch: typeof member.token_version === 'number' ? member.token_version : 0,
    accountTokenVersion:
      typeof account.token_version === 'number' ? account.token_version : 0,
  };
}

async function riderTokenVersion(riderId: string): Promise<number> {
  const { data } = await supabase
    .from('riders')
    .select('token_version')
    .eq('id', riderId)
    .maybeSingle();
  const row = data as { token_version?: number } | null;
  return typeof row?.token_version === 'number' ? row.token_version : 0;
}

/**
 * S4-04: rider tokens are tenant-bound. E2E fixtures mint a token for the
 * rider's active membership so delivery/location actions accept it.
 */
async function riderActiveMembership(
  riderId: string
): Promise<{ restaurant_id: string; membership_epoch: number } | null> {
  const { data } = await supabase
    .from('rider_memberships')
    .select('restaurant_id, membership_epoch')
    .eq('rider_id', riderId)
    .eq('status', 'active')
    .maybeSingle();
  const row = data as { restaurant_id?: string; membership_epoch?: number } | null;
  if (!row?.restaurant_id) return null;
  return {
    restaurant_id: row.restaurant_id,
    membership_epoch:
      typeof row.membership_epoch === 'number' ? row.membership_epoch : 0,
  };
}

export async function mintAdminToken(): Promise<string> {
  const claims = await adminSessionClaims();
  return new SignJWT({
    role: 'admin',
    sub: claims.accountId,
    restaurant_id: claims.tenantId,
    tv: claims.membershipEpoch,
    atv: claims.accountTokenVersion,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(JWT_ISSUER)
    .setAudience('go4bite:admin')
    .setIssuedAt()
    .setExpirationTime('24h')
    .sign(roleSecret('admin'));
}

/**
 * S4-02: the admin surface only honours the account-bound `__Host-` cookie.
 *
 * Use `domain` + `path: '/'` rather than `url`: Playwright/Chromium rejects a
 * `__Host-` cookie passed as `{ url: 'http://localhost:3000', secure: true }`
 * with `Protocol error (Storage.setCookies): Invalid cookie fields`. The
 * domain form is still accepted as host-only and is sent on http://localhost.
 */
export function adminSessionCookie(
  value: string,
  baseURL = process.env.E2E_BASE_URL || 'http://localhost:3000',
) {
  const hostname = new URL(baseURL).hostname;
  return {
    name: ADMIN_SESSION_COOKIE,
    value,
    domain: hostname,
    path: '/',
    httpOnly: true,
    secure: true,
    sameSite: 'Strict' as const,
  };
}

export async function setAdminSession(
  context: BrowserContext,
  value?: string,
): Promise<void> {
  await context.addCookies([adminSessionCookie(value ?? (await mintAdminToken()))]);
}

export async function mintRiderToken(rider: {
  id: string;
  name: string;
  phone: string;
}): Promise<string> {
  const membership = await riderActiveMembership(rider.id);
  return new SignJWT({
    id: rider.id,
    name: rider.name,
    phone: rider.phone,
    role: 'rider',
    token_version: await riderTokenVersion(rider.id),
    restaurant_id: membership?.restaurant_id ?? null,
    mtv: membership?.membership_epoch ?? null,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(JWT_ISSUER)
    .setAudience('go4bite:rider')
    .setIssuedAt()
    .setExpirationTime('7d')
    .sign(roleSecret('rider'));
}
