import type { AuthTenantResult } from '@/lib/authTenant';

/**
 * Resolves the tenant slug that admin settings forms use to build tenant-scoped
 * links (such as the WhatsApp order QR). Returns undefined when the request
 * tenant is unresolved or invalid so forms never fall back to the apex origin.
 */
export function resolveSettingsTenantSlug(result: AuthTenantResult): string | undefined {
  return result.ok && result.tenant ? result.tenant.slug : undefined;
}
