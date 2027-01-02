/**
 * Owner bell timing (S1-04).
 *
 * The customer gets a 30-second release window after the order is placed (and
 * paid, for online orders) before the owner may accept. The bell then rings for
 * a fixed five minutes; past that the order is left to auto-cancel.
 *
 * Anchor: `COALESCE(paid_at, created_at)` for online orders, `created_at` for
 * COD. `paid_at` is written server-side by the capture trigger.
 */
import {
  RELEASE_WINDOW_SECONDS,
  resolveReleaseAnchorMs,
  resolveReleaseAtMs,
} from '@/lib/releaseWindow';

export { RELEASE_WINDOW_SECONDS };
export const BELL_WINDOW_MINUTES = 5;

export type BellPhase = 'pre_release' | 'released' | 'expired' | 'invalid';

export interface BellOrderTiming {
  payment_method: string | null;
  payment_status: string | null;
  paid_at: string | null;
  created_at: string | null;
}

export interface BellState {
  phase: BellPhase;
  /** ISO timestamp the bell was anchored to, when resolvable. */
  anchorIso: string | null;
  /** ISO timestamp the release window ends (owner may accept after this). */
  releaseAtIso: string | null;
  /** ISO timestamp the bell closes (auto-cancel follows). */
  bellEndsAtIso: string | null;
}

export const BELL_MESSAGES = {
  releaseWindow:
    'This order is still in its 30-second release window. The customer can still cancel for free.',
  afterBell: 'The accept window has closed. This order will auto-cancel.',
  reasonRequired: 'Choose a reason before rejecting this order.',
  notConfirmed: 'Only confirmed orders can be accepted or rejected.',
  notFound: 'Order not found',
  stateChanged: 'Order state changed — refresh and try again',
} as const;

export const REJECTION_REASONS = [
  'Too busy right now',
  'Out of stock',
  'Closing soon',
  'Cannot deliver to this address',
  'Other',
] as const;

export type RejectionReason = (typeof REJECTION_REASONS)[number];

export function isRejectionReason(value: string): value is RejectionReason {
  return (REJECTION_REASONS as readonly string[]).includes(value);
}

function emptyBell(phase: BellPhase): BellState {
  return { phase, anchorIso: null, releaseAtIso: null, bellEndsAtIso: null };
}

export function resolveBellState(order: BellOrderTiming, nowMs: number = Date.now()): BellState {
  // An unpaid online order never rings: it is still `created`, not `confirmed`,
  // and the abandoned-order cleanup owns it.
  if (order.payment_method !== 'cod' && order.payment_status !== 'paid') {
    return emptyBell('invalid');
  }

  const anchorMs = resolveReleaseAnchorMs(order);
  const releaseAtMs = resolveReleaseAtMs(order, RELEASE_WINDOW_SECONDS);
  if (anchorMs === null || releaseAtMs === null) return emptyBell('invalid');
  const anchorIso = new Date(anchorMs).toISOString();

  const bellEndsAtMs = releaseAtMs + BELL_WINDOW_MINUTES * 60 * 1000;

  const phase: BellPhase =
    nowMs < releaseAtMs ? 'pre_release' : nowMs >= bellEndsAtMs ? 'expired' : 'released';

  return {
    phase,
    anchorIso,
    releaseAtIso: new Date(releaseAtMs).toISOString(),
    bellEndsAtIso: new Date(bellEndsAtMs).toISOString(),
  };
}

/** Seconds left in the bell, or 0 once it has expired. */
export function bellSecondsRemaining(state: BellState, nowMs: number = Date.now()): number {
  if (!state.bellEndsAtIso) return 0;
  return Math.max(0, Math.ceil((Date.parse(state.bellEndsAtIso) - nowMs) / 1000));
}
