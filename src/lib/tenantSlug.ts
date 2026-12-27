export const TENANT_HEADER = 'x-go4bite-tenant';

export const FORGED_TENANT_HEADERS = [TENANT_HEADER, 'x-go4bite-tenant-id', 'x-restaurant-id'] as const;

export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'admin',
  'checkout',
  'track',
  't',
  'drop',
  'rider',
  'api',
  // S4-06: the platform operator surface is an apex route and can never be a
  // restaurant slug.
  'platform',
  'setup',
  'privacy',
  'terms',
  'manifest.webmanifest',
  'favicon.ico',
  '_next',
  'assets',
  'static',
  'cdn',
  'status',
  'docs',
]);

export function normalizeTenantSlug(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const slug = raw.trim().toLowerCase();
  if (!slug || RESERVED_SLUGS.has(slug) || !SLUG_RE.test(slug)) return null;
  return slug;
}
