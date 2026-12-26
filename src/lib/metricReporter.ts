import {
  METRIC_ENDPOINT,
  METRIC_NAMES,
  METRIC_NAVIGATION_TYPES,
  METRIC_RATINGS,
  normalizeMetricPayload,
  parseSampleRate,
  sanitizeRoute,
  shouldSample,
  type MetricName,
  type MetricNavigationType,
  type MetricPayload,
  type MetricRating,
  type ViewportBucket,
} from '@/lib/metrics';

export interface MetricReportInput {
  route: string;
  metric: string;
  value: number;
  rating: string;
  navigationType?: string;
  viewport?: ViewportBucket;
}

export const NAV_TRANSITION_GOOD_MS = 1000;
export const NAV_TRANSITION_POOR_MS = 3000;

export function rateNavTransition(valueMs: number): MetricRating {
  if (valueMs <= NAV_TRANSITION_GOOD_MS) return 'good';
  if (valueMs <= NAV_TRANSITION_POOR_MS) return 'needs-improvement';
  return 'poor';
}

export function getViewportBucket(): ViewportBucket {
  if (typeof window === 'undefined' || typeof window.innerWidth !== 'number') return 'unknown';
  const width = window.innerWidth;
  if (!Number.isFinite(width) || width <= 0) return 'unknown';
  if (width < 768) return 'mobile';
  if (width < 1024) return 'tablet';
  return 'desktop';
}

function normalizeNavigationType(value: string | undefined): MetricNavigationType {
  return typeof value === 'string' &&
    (METRIC_NAVIGATION_TYPES as readonly string[]).includes(value)
    ? (value as MetricNavigationType)
    : 'navigate';
}

function configuredSampleRate(): number {
  return parseSampleRate(process.env.NEXT_PUBLIC_WEB_VITALS_SAMPLE_RATE);
}

function buildPayload(input: MetricReportInput): MetricPayload | null {
  const route = sanitizeRoute(input.route);
  if (!route) return null;
  if (
    typeof input.metric !== 'string' ||
    !(METRIC_NAMES as readonly string[]).includes(input.metric)
  ) {
    return null;
  }
  if (
    typeof input.rating !== 'string' ||
    !(METRIC_RATINGS as readonly string[]).includes(input.rating)
  ) {
    return null;
  }

  const payload: MetricPayload = {
    route,
    metric: input.metric as MetricName,
    value: input.value,
    rating: input.rating as MetricRating,
    navigationType: normalizeNavigationType(input.navigationType),
    viewport: input.viewport ?? getViewportBucket(),
  };
  return normalizeMetricPayload(payload);
}

function sendPayload(payload: MetricPayload): void {
  const body = JSON.stringify(payload);
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      if (navigator.sendBeacon(METRIC_ENDPOINT, body)) return;
    }
  } catch {
    // Fall through to fetch; diagnostics must never surface errors.
  }

  try {
    if (typeof fetch === 'function') {
      const pending = fetch(METRIC_ENDPOINT, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
        keepalive: true,
      });
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    }
  } catch {
    // Diagnostics are best-effort and must never affect the page.
  }
}

export function reportMetric(input: MetricReportInput, sampleKey?: string): boolean {
  const payload = buildPayload(input);
  if (!payload) return false;

  const key =
    typeof sampleKey === 'string' && sampleKey.length > 0
      ? sampleKey
      : `${payload.route}|${payload.metric}|${payload.navigationType}|${payload.viewport}|${Math.round(payload.value)}`;
  if (!shouldSample(key, configuredSampleRate())) return false;

  sendPayload(payload);
  return true;
}
