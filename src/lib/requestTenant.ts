import { getDeploymentTenantId } from '@/lib/razorpayCredentials';
import {
  getTenantSlugFromHeaders,
  requireTenant,
  TenantResolutionError,
  type Tenant,
} from '@/lib/tenant';

/**
 * How the current request resolved its tenant.
 *
 * - `path`: the proxy saw a slug and set the tenant header; the slug resolved
 *   to an active tenant. This is the only tenant source for slug-routed pages.
 * - `apex`: no slug was present (or there is no request scope). Only here may
 *   the deployment-tenant bridge apply.
 * - `invalid`: a slug WAS present but could not be resolved to an active
 *   tenant. Callers must fail closed: never fall back to the deployment tenant.
 */
export type RequestTenant =
  | { kind: 'path'; tenant: Tenant }
  | { kind: 'apex' }
  | { kind: 'invalid'; error: string };

/**
 * Resolve the request tenant without ever using the deployment bridge for a
 * slug-routed request. A slug that cannot be resolved is `invalid`, so a
 * storefront checkout at `/<unknown-slug>` fails closed instead of charging
 * the deployment tenant.
 */
export async function getRequestTenant(): Promise<RequestTenant> {
  let slug: string | null = null;
  try {
    slug = await getTenantSlugFromHeaders();
  } catch {
    // No Next.js request scope (internal call, CLI, unit test): apex.
    return { kind: 'apex' };
  }

  if (!slug) return { kind: 'apex' };

  try {
    return { kind: 'path', tenant: await requireTenant() };
  } catch (err) {
    if (err instanceof TenantResolutionError) {
      return { kind: 'invalid', error: err.message };
    }
    throw err;
  }
}

export interface OrderTenantContext {
  tenantId: string;
  /** `path` = slug route; `bridge` = apex deployment tenant. */
  source: 'path' | 'bridge';
}

/**
 * Tenant context for order creation:
 * - path tenant for a slug-routed request, failing closed when it cannot be
 *   resolved;
 * - deployment bridge for an apex request;
 * - null when neither source resolves.
 *
 * PaymentTenantError from the bridge is intentionally propagated so the
 * caller can surface the exact configuration problem.
 */
export async function resolveOrderTenant(): Promise<OrderTenantContext | null> {
  const requestTenant = await getRequestTenant();

  if (requestTenant.kind === 'invalid') {
    throw new TenantResolutionError(requestTenant.error);
  }
  if (requestTenant.kind === 'path') {
    return { tenantId: requestTenant.tenant.id, source: 'path' };
  }

  const tenantId = await getDeploymentTenantId();
  return tenantId ? { tenantId, source: 'bridge' } : null;
}

export async function resolveOrderTenantId(): Promise<string | null> {
  return (await resolveOrderTenant())?.tenantId ?? null;
}

/**
 * Result of resolving a tenant for admin/owner read surfaces.
 *
 * `ok: true` always carries a concrete tenant id (never "all tenants").
 * Failures are discriminated by `kind`:
 * - `invalid-slug`: a slug was present but did not resolve; never falls back
 *   to the deployment bridge.
 * - `no-bridge-tenant`: an apex request with no configured deployment bridge
 *   (production SaaS apex), so callers fail closed.
 * - `bridge-error`: the bridge is configured but misconfigured/failed; admin
 *   reads fail closed instead of crashing with an unhandled exception.
 */
export type ReadTenantResolution =
  | { ok: true; tenantId: string; source: 'path' | 'bridge' }
  | {
      ok: false;
      kind: 'invalid-slug' | 'no-bridge-tenant' | 'bridge-error';
      error: string;
    };

const UNKNOWN_RESTAURANT = 'Unknown restaurant';

/**
 * Shared tenant resolution for admin/owner reads and reports.
 *
 * Resolution order: path tenant (`getRequestTenant()` `kind === 'path'`) ->
 * deployment bridge tenant (`getDeploymentTenantId()`, dev/E2E only) ->
 * fail closed. Unlike `resolveOrderTenant()`, an invalid slug never falls
 * back to the bridge and a throwing bridge resolves to a failure instead of
 * propagating, so read callers can return their normal failure shape.
 */
export async function resolveReadTenant(): Promise<ReadTenantResolution> {
  const requestTenant = await getRequestTenant();

  if (requestTenant.kind === 'invalid') {
    return { ok: false, kind: 'invalid-slug', error: UNKNOWN_RESTAURANT };
  }
  if (requestTenant.kind === 'path') {
    return { ok: true, tenantId: requestTenant.tenant.id, source: 'path' };
  }

  try {
    const tenantId = await getDeploymentTenantId();
    if (tenantId) {
      return { ok: true, tenantId, source: 'bridge' };
    }
    return { ok: false, kind: 'no-bridge-tenant', error: UNKNOWN_RESTAURANT };
  } catch {
    return { ok: false, kind: 'bridge-error', error: UNKNOWN_RESTAURANT };
  }
}
