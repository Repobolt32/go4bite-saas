import {
  getTenantSlugFromHeaders,
  requireTenant,
  resolveBridgeTenant,
  TenantResolutionError,
  type Tenant,
} from '@/lib/tenant';

export type AuthTenantResult =
  | { ok: true; tenant: Tenant | null }
  | { ok: false; error: string };

/**
 * Resolves the active tenant for auth/TOTP flows without modifying tenant-core:
 * - When a tenant slug header is present (from proxy.ts), requireTenant() must succeed;
 *   unknown or suspended slugs fail closed.
 * - On apex requests without a slug header, falls back to resolveBridgeTenant().
 */
export async function resolveAuthTenant(): Promise<AuthTenantResult> {
  let slug: string | null = null;
  try {
    slug = await getTenantSlugFromHeaders();
  } catch {
    slug = null;
  }

  if (slug) {
    try {
      const tenant = await requireTenant();
      return { ok: true, tenant };
    } catch (err) {
      if (err instanceof TenantResolutionError) {
        return { ok: false, error: 'Unknown restaurant' };
      }
      throw err;
    }
  }

  try {
    const bridge = await resolveBridgeTenant();
    return { ok: true, tenant: bridge };
  } catch {
    return { ok: true, tenant: null };
  }
}
