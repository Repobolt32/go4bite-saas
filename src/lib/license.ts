import { logger } from '@/lib/logger';

export type LicenseState = 'unconfigured' | 'active' | 'grace' | 'locked' | 'fail_open';

const GRACE_DAYS = 3;
const DEFAULT_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const PLAN_CACHE_TTL_MS = 5 * 60 * 1000;
/** A fail-open verdict is an outage guess, not a fact: re-check it soon. */
const FAIL_OPEN_CACHE_TTL_MS = 60 * 1000;
/**
 * VC-5.7: fail-open is an outage allowance, not a free-forever licence. After
 * this much continuous failure we refuse orders until the service answers.
 */
const DEFAULT_FAIL_OPEN_MAX_MS = 6 * 60 * 60 * 1000;

function cacheTtlMs(): number {
  const override = Number(process.env.LICENSE_CACHE_TTL_MS);
  return Number.isFinite(override) && override > 0 ? override : DEFAULT_CACHE_TTL_MS;
}

function failOpenMaxMs(): number {
  const override = Number(process.env.LICENSE_FAIL_OPEN_MAX_MS);
  return Number.isFinite(override) && override > 0 ? override : DEFAULT_FAIL_OPEN_MAX_MS;
}

function allowUnconfigured(): boolean {
  if (process.env.LICENSE_ALLOW_UNCONFIGURED === 'true') return true;
  return process.env.NODE_ENV !== 'production';
}

interface CacheEntry {
  state: LicenseState;
  expiresAt: number;
}

let cache: CacheEntry | null = null;
let planCache: { info: LicensePlanInfo | null; expiresAt: number } | null = null;

function isConfigured(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_RESTO_ID &&
      process.env.NEXT_PUBLIC_LICENSE_URL &&
      process.env.NEXT_PUBLIC_LICENSE_ANON_KEY
  );
}

interface LicenseRow {
  plan_expiry: string;
  active: boolean;
  plan_id?: string | null;
  included_orders?: number | null;
  overage_rate?: number | null;
  price_locked?: boolean | null;
  locked_price_inr?: number | null;
}

/**
 * Plan dates are calendar days in IST (the business timezone), like
 * `plans.ts` does for quotas. Parsing server-local midnight made the
 * expiry drift by the host's UTC offset (S13).
 */
export function parsePlanExpiryMs(planDate: string): number {
  return new Date(`${planDate}T23:59:59+05:30`).getTime();
}

function evaluateState(row: LicenseRow | null): LicenseState {
  if (!row) return 'locked';
  if (!row.active) return 'locked';
  const expiryMs = parsePlanExpiryMs(row.plan_expiry);
  if (Number.isNaN(expiryMs)) return 'fail_open';
  const now = Date.now();
  const graceEnd = expiryMs + GRACE_DAYS * 24 * 60 * 60 * 1000;
  if (expiryMs >= now) return 'active';
  if (graceEnd >= now) return 'grace';
  return 'locked';
}

let lastAlertedState: LicenseState | null = null;

/**
 * Seam for ops alerting: fires once per transition into locked/fail_open,
 * resets after a healthy state so a relapse alerts again. No external
 * service yet — structured logger.error is the integration point.
 */
export function alertLicenseTransition(state: LicenseState): void {
  if (state !== 'locked' && state !== 'fail_open') {
    lastAlertedState = null;
    return;
  }
  if (lastAlertedState === state) return;
  lastAlertedState = state;
  const detail =
    state === 'locked'
      ? 'restaurant row missing/deactivated or plan expired past grace — orders are being refused'
      : 'central license service unreachable — failing open';
  logger.error(
    `[license][ALERT] License state ${state}: ${detail}. Check the central restaurants row (restaurant_id, active, plan_expiry).`
  );
}

let failOpenSince: number | null = null;

/**
 * VC-5.7: bound how long an outage can keep the restaurant free. Alerts when
 * the budget is exhausted, then fails closed.
 */
function failOpenVerdict(): LicenseState {
  const now = Date.now();
  if (failOpenSince === null) failOpenSince = now;
  const elapsedMs = now - failOpenSince;
  if (elapsedMs >= failOpenMaxMs()) {
    if (lastAlertedState !== 'locked') {
      logger.error(
        `[license][ALERT] Fail-open budget exhausted after ${Math.round(elapsedMs / 60_000)} min; ` +
          'refusing orders until the central license service responds.'
      );
    }
    alertLicenseTransition('locked');
    return 'locked';
  }
  alertLicenseTransition('fail_open');
  return 'fail_open';
}

async function fetchLicenseRow(): Promise<{ row: LicenseRow | null; state: LicenseState }> {
  if (!isConfigured()) {
    if (!allowUnconfigured()) {
      if (lastAlertedState !== 'locked') {
        logger.error(
          '[license][ALERT] License env is unconfigured in production; refusing orders (fail-closed). ' +
            'Set NEXT_PUBLIC_RESTO_ID, NEXT_PUBLIC_LICENSE_URL and NEXT_PUBLIC_LICENSE_ANON_KEY, ' +
            'or LICENSE_ALLOW_UNCONFIGURED=true to opt out explicitly.'
        );
      }
      alertLicenseTransition('locked');
      return { row: null, state: 'locked' };
    }
    return { row: null, state: 'unconfigured' };
  }

  const url =
    `${process.env.NEXT_PUBLIC_LICENSE_URL}/rest/v1/restaurants` +
    `?restaurant_id=eq.${encodeURIComponent(process.env.NEXT_PUBLIC_RESTO_ID as string)}` +
    `&select=*`;

  try {
    const res = await fetch(url, {
      headers: {
        apikey: process.env.NEXT_PUBLIC_LICENSE_ANON_KEY as string,
        Authorization: `Bearer ${process.env.NEXT_PUBLIC_LICENSE_ANON_KEY as string}`,
      },
    });
    if (!res.ok) {
      logger.error(`[license] Central license service returned ${res.status} — failing open`);
      return { row: null, state: failOpenVerdict() };
    }
    const rows = (await res.json()) as LicenseRow[];
    failOpenSince = null;
    const row = rows[0] ?? null;
    const state = evaluateState(row);
    alertLicenseTransition(state);
    return { row, state };
  } catch (err) {
    logger.error('[license] Failed to reach central license service — failing open', err);
    return { row: null, state: failOpenVerdict() };
  }
}

async function fetchLicenseState(): Promise<LicenseState> {
  return (await fetchLicenseRow()).state;
}

/** Fresh check — used by admin login. Never cached. */
export async function checkLicense(): Promise<{ state: LicenseState; message?: string }> {
  const state = await fetchLicenseState();
  const messages: Partial<Record<LicenseState, string>> = {
    grace: 'Plan expired — inside grace period. Contact support to renew.',
    locked: 'Plan expired or deactivated. Contact support to renew.',
  };
  return { state, message: messages[state] };
}

/**
 * Cached check — used by customer-facing pages. 6h TTL for friendly states,
 * a minute for fail_open (an outage verdict must not outlive the outage),
 * and never for locked: renewal must take effect on the next check (B1).
 */
export async function getLicenseState(): Promise<LicenseState> {
  if (cache && cache.expiresAt > Date.now()) return cache.state;
  const state = await fetchLicenseState();
  if (state !== 'locked') {
    const ttl = state === 'fail_open' ? Math.min(cacheTtlMs(), FAIL_OPEN_CACHE_TTL_MS) : cacheTtlMs();
    cache = { state, expiresAt: Date.now() + ttl };
  }
  return state;
}

/** Test/reset hook. */
export function resetLicenseCache(): void {
  cache = null;
  planCache = null;
  lastAlertedState = null;
  failOpenSince = null;
}

const DEFAULT_OVERAGE_RATE = 2.5;

export interface LicensePlanInfo {
  state: LicenseState;
  planId: string | null;
  includedOrders: number | null;
  overageRateINR: number;
  priceLocked: boolean;
  /**
   * Stored locked price from the central row (`locked_price_inr`), when the
   * clone has run the column migration. null = not stored → callers fall
   * back to code plan constants (best effort). See S12.
   */
  priceINR: number | null;
  planExpiry: string | null;
}

/**
 * Fresh plan/quota view of the central license row (advisory only —
 * never used to gate order placement). null = license unconfigured.
 * Missing plan fields = legacy license → treated as unlimited.
 */
export async function getLicensePlanInfo(): Promise<LicensePlanInfo | null> {
  if (planCache && planCache.expiresAt > Date.now()) return planCache.info;
  const { row, state } = await fetchLicenseRow();
  if (state === 'unconfigured') return null;
  const info: LicensePlanInfo = {
    state,
    planId: row?.plan_id ?? null,
    includedOrders: typeof row?.included_orders === 'number' ? row.included_orders : null,
    overageRateINR: typeof row?.overage_rate === 'number' ? row.overage_rate : DEFAULT_OVERAGE_RATE,
    priceLocked: row?.price_locked === true,
    priceINR: typeof row?.locked_price_inr === 'number' ? row.locked_price_inr : null,
    planExpiry: row?.plan_expiry ?? null,
  };
  planCache = state === 'locked' ? null : { info, expiresAt: Date.now() + PLAN_CACHE_TTL_MS };
  return info;
}
