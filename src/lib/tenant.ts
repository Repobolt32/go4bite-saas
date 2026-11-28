import { headers } from 'next/headers';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { TENANT_HEADER, normalizeTenantSlug } from '@/lib/tenantSlug';

export { TENANT_HEADER } from '@/lib/tenantSlug';

export type TenantStatus = 'active' | 'suspended' | 'closed';

export interface Tenant {
  id: string;
  slug: string;
  name: string;
  status: TenantStatus;
  timezone: string;
  currency: string;
}

interface RestaurantTenantRow {
  id: string;
  name: string;
  slug: string | null;
  status: string;
  timezone: string;
  currency: string;
}

export class TenantResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TenantResolutionError';
  }
}

function toTenant(row: RestaurantTenantRow): Tenant {
  return {
    id: row.id,
    slug: row.slug as string,
    name: row.name,
    status: row.status as TenantStatus,
    timezone: row.timezone,
    currency: row.currency,
  };
}

export async function getTenantSlugFromHeaders(): Promise<string | null> {
  const requestHeaders = await headers();
  return normalizeTenantSlug(requestHeaders.get(TENANT_HEADER));
}

export async function resolveTenantBySlug(slug: string): Promise<Tenant | null> {
  const normalized = normalizeTenantSlug(slug);
  if (!normalized) return null;

  const { data, error } = await supabaseAdmin
    .from('restaurants')
    .select('id, name, slug, status, timezone, currency')
    .eq('slug', normalized)
    .maybeSingle();

  if (error || !data || !data.slug) return null;
  return toTenant(data);
}

export async function requireTenant(): Promise<Tenant> {
  const slug = await getTenantSlugFromHeaders();
  if (!slug) {
    throw new TenantResolutionError('No tenant in request path');
  }

  const tenant = await resolveTenantBySlug(slug);
  if (!tenant) {
    throw new TenantResolutionError(`Unknown restaurant: ${slug}`);
  }
  if (tenant.status !== 'active') {
    throw new TenantResolutionError(`Restaurant unavailable: ${slug}`);
  }

  return tenant;
}

export async function requireTenantId(): Promise<string> {
  return (await requireTenant()).id;
}

export async function assertTenantMatchesSession(
  tenantId: string,
  sessionTenantId: unknown
): Promise<void> {
  if (typeof sessionTenantId !== 'string' || sessionTenantId !== tenantId) {
    throw new TenantResolutionError('Session tenant does not match request tenant');
  }
}

/**
 * Rider tenant authority: the proxy path when present, otherwise the verified
 * JWT membership. An identity-only token (null) is rejected for tenant actions.
 */
export async function resolveRiderTenantId(sessionTenantId: string | null): Promise<string> {
  const headerSlug = await getTenantSlugFromHeaders();
  if (!headerSlug) {
    if (!sessionTenantId) throw new TenantResolutionError('No active restaurant membership');
    return sessionTenantId;
  }
  const tenant = await requireTenant();
  await assertTenantMatchesSession(tenant.id, sessionTenantId);
  return tenant.id;
}

// TODO(P6): apex dev/E2E bridge; remove after the slug cutover.
export async function resolveBridgeTenant(): Promise<Tenant | null> {
  const legacyId = process.env.NEXT_PUBLIC_RESTO_ID;
  if (!legacyId) return null;

  const { data, error } = await supabaseAdmin
    .from('restaurants')
    .select('id, name, slug, status, timezone, currency')
    .eq('restaurant_id', legacyId)
    .maybeSingle();

  if (error || !data || !data.slug) return null;
  return toTenant(data);
}
