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
export const RELEASE_WINDOW_SECONDS = 30;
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

/**
 * Reasons for the audited post-accept Unable-to-Fulfil exit (S1-06). This is a
 * deliberate owner-caused cancellation, never a one-tap action, so the reason
 * is structured the same way as a bell Reject.
 */
export const UNABLE_TO_FULFIL_REASONS = [
  'Out of stock',
  'Kitchen equipment failure',
  'Too busy to fulfil',
  'Ingredient unavailable',
  'Other',
] as const;

export type UnableToFulfilReason = (typeof UNABLE_TO_FULFIL_REASONS)[number];

export function isUnableToFulfilReason(value: string): value is UnableToFulfilReason {
  return (UNABLE_TO_FULFIL_REASONS as readonly string[]).includes(value);
}

export const UTF_MESSAGES = {
  beforeAccept:
    'Unable to Fulfil is only available after Accept. Use Reject at the bell for an unaccepted order.',
  withRider:
    'Unable to Fulfil is not available once a rider is assigned or the order has been dispatched.',
  notAvailable: 'Unable to Fulfil is only available on an accepted preparing or ready order with no rider.',
  reasonRequired: 'Choose a reason before declaring this order unable to fulfil.',
  notFound: 'Order not found',
  stateChanged: 'Order state changed — refresh and try again',
} as const;

function emptyBell(phase: BellPhase): BellState {
  return { phase, anchorIso: null, releaseAtIso: null, bellEndsAtIso: null };
}

export function resolveBellState(order: BellOrderTiming, nowMs: number = Date.now()): BellState {
  // An unpaid online order never rings: it is still `created`, not `confirmed`,
  // and the abandoned-order cleanup owns it.
  if (order.payment_method !== 'cod' && order.payment_status !== 'paid') {
    return emptyBell('invalid');
  }

  const anchorIso =
    order.payment_method === 'cod'
      ? order.created_at
      : order.paid_at ?? order.created_at;

  if (!anchorIso) return emptyBell('invalid');
  const anchorMs = Date.parse(anchorIso);
  if (Number.isNaN(anchorMs)) return emptyBell('invalid');

  const releaseAtMs = anchorMs + RELEASE_WINDOW_SECONDS * 1000;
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
