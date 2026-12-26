import { RESERVED_SLUGS, SLUG_RE } from '@/lib/tenantSlug';

export const METRIC_ENDPOINT = '/api/metric';

export const METRIC_NAMES = ['LCP', 'INP', 'CLS', 'FCP', 'TTFB', 'NAV_TRANSITION'] as const;
export type MetricName = (typeof METRIC_NAMES)[number];

export const METRIC_RATINGS = ['good', 'needs-improvement', 'poor'] as const;
export type MetricRating = (typeof METRIC_RATINGS)[number];

export const METRIC_NAVIGATION_TYPES = [
  'navigate',
  'reload',
  'back-forward',
  'back-forward-cache',
  'prerender',
  'restore',
  'soft-navigation',
] as const;
export type MetricNavigationType = (typeof METRIC_NAVIGATION_TYPES)[number];

export const VIEWPORT_BUCKETS = ['mobile', 'tablet', 'desktop', 'unknown'] as const;
export type ViewportBucket = (typeof VIEWPORT_BUCKETS)[number];

export interface MetricPayload {
  route: string;
  metric: MetricName;
  value: number;
  rating: MetricRating;
  navigationType: MetricNavigationType;
  viewport: ViewportBucket;
}

export const METRIC_PAYLOAD_KEYS = [
  'route',
  'metric',
  'value',
  'rating',
  'navigationType',
  'viewport',
] as const;

const MAX_ROUTE_LENGTH = 128;

/**
 * Reduce a pathname to a PII-free route template: strips query/hash,
 * replaces the tenant slug (first path segment when it is not a reserved
 * apex root) with `[tenant]`, and collapses dynamic segments (phone, token,
 * order id) to bracket placeholders.
 */
export function sanitizeRoute(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  let path = raw.split('#')[0].split('?')[0].trim();
  if (!path.startsWith('/') || path.length > MAX_ROUTE_LENGTH) return null;
  if (/[\s@%\\]/.test(path)) return null;

  path = path.replace(/\/{2,}/g, '/');
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);

  if (path === '/track/order' || path.startsWith('/track/order/')) {
    return path === '/track/order' ? '/track/order' : '/track/order/[id]';
  }
  if (path.startsWith('/track/') && path !== '/track/') return '/track/[phone]';
  if (path.startsWith('/t/')) return '/t/[token]';

  const segments = path.split('/').slice(1);
  const safe: string[] = [];
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (segment === '') continue;
    if (index === 0 && !RESERVED_SLUGS.has(segment) && SLUG_RE.test(segment)) {
      safe.push('[tenant]');
    } else if (/^[a-z][a-z-]*$/.test(segment) || /^\[[a-z]+\]$/.test(segment)) {
      safe.push(segment);
    } else if (/^[A-Za-z0-9._~-]+$/.test(segment)) {
      safe.push('[id]');
    } else {
      return null;
    }
  }
  return `/${safe.join('/')}`;
}

/**
 * Validate and normalize an untrusted metric sample. Rejects unknown keys so
 * PII smuggled alongside the allowed fields can never reach the logs.
 */
export function normalizeMetricPayload(raw: unknown): MetricPayload | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  const keys = Object.keys(obj);
  if (keys.length !== METRIC_PAYLOAD_KEYS.length) return null;
  if (!keys.every((key) => (METRIC_PAYLOAD_KEYS as readonly string[]).includes(key))) return null;

  if (typeof obj.route !== 'string') return null;
  const route = sanitizeRoute(obj.route);
  if (!route || route !== obj.route) return null;

  if (typeof obj.metric !== 'string' || !(METRIC_NAMES as readonly string[]).includes(obj.metric)) {
    return null;
  }
  if (typeof obj.value !== 'number' || !Number.isFinite(obj.value) || obj.value < 0) return null;
  if (typeof obj.rating !== 'string' || !(METRIC_RATINGS as readonly string[]).includes(obj.rating)) {
    return null;
  }
  if (
    typeof obj.navigationType !== 'string' ||
    !(METRIC_NAVIGATION_TYPES as readonly string[]).includes(obj.navigationType)
  ) {
    return null;
  }
  if (
    typeof obj.viewport !== 'string' ||
    !(VIEWPORT_BUCKETS as readonly string[]).includes(obj.viewport)
  ) {
    return null;
  }

  return {
    route,
    metric: obj.metric as MetricName,
    value: obj.value,
    rating: obj.rating as MetricRating,
    navigationType: obj.navigationType as MetricNavigationType,
    viewport: obj.viewport as ViewportBucket,
  };
}

export const DEFAULT_METRIC_SAMPLE_RATE = 0.25;

export function parseSampleRate(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_METRIC_SAMPLE_RATE;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) return DEFAULT_METRIC_SAMPLE_RATE;
  return parsed;
}

function hashSampleKey(key: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  // Murmur3 finalizer so keys sharing a long prefix still spread evenly.
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

export function sampleFraction(key: string): number {
  return hashSampleKey(key) / 0x100000000;
}

/**
 * Deterministic sampling: the same key and rate always yield the same decision,
 * so tests and post-deploy log analysis do not depend on Math.random().
 */
export function shouldSample(key: string, rate: number): boolean {
  if (!Number.isFinite(rate) || rate <= 0) return false;
  if (rate >= 1) return true;
  return sampleFraction(key) < rate;
}
