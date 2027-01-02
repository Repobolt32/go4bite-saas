/**
 * Shared owner release-window policy (S1-04 / issue #40).
 *
 * A confirmed order is released to the owner only after the customer's
 * free-cancel window has elapsed. The window is anchored on payment time
 * (`paid_at`) for online orders and creation time (`created_at`) for COD.
 * Exactly at the boundary the order is released.
 *
 * This module is pure so the owner-read filter, the bell, the accept gate, the
 * admin layout countdown, and the owner cancellation gate all agree on one
 * rule and one constant.
 */
export const RELEASE_WINDOW_SECONDS = 30;

export interface ReleaseWindowOrder {
  payment_method?: string | null;
  paid_at?: string | null;
  created_at?: string | null;
}

/** The instant the release window starts, in epoch ms, or null when unresolvable. */
export function resolveReleaseAnchorMs(order: ReleaseWindowOrder): number | null {
  const anchorIso =
    order.payment_method === 'cod' ? order.created_at : order.paid_at ?? order.created_at;
  if (!anchorIso) return null;
  const anchorMs = Date.parse(anchorIso);
  return Number.isNaN(anchorMs) ? null : anchorMs;
}

/** The instant the order becomes visible to the owner, in epoch ms. */
export function resolveReleaseAtMs(
  order: ReleaseWindowOrder,
  windowSeconds: number = RELEASE_WINDOW_SECONDS,
): number | null {
  const anchorMs = resolveReleaseAnchorMs(order);
  if (anchorMs === null) return null;
  return anchorMs + windowSeconds * 1000;
}

/** True once the release window has elapsed (released exactly at the boundary). */
export function isReleasedToOwner(
  order: ReleaseWindowOrder,
  nowMs: number,
  windowSeconds: number = RELEASE_WINDOW_SECONDS,
): boolean {
  const releaseAtMs = resolveReleaseAtMs(order, windowSeconds);
  return releaseAtMs !== null && nowMs >= releaseAtMs;
}
