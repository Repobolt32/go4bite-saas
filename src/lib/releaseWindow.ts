/**
 * Release-to-owner time policy (ADR-0002/0004).
 *
 * A paid order reaches the owner only after the customer's free-cancel window.
 * The anchor is payment time (`paid_at`) for online orders and creation time
 * (`created_at`) for COD. Pure and client-safe: the window value is passed in,
 * so the server's CANCEL_FREE_WINDOW_SECONDS stays the single configurable
 * source and no caller re-derives it.
 */

export interface ReleaseWindowOrder {
  payment_method?: string | null;
  paid_at?: string | null;
  created_at?: string | null;
}

function toMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isNaN(ms) ? null : ms;
}

/** The instant the free-cancel window starts counting, in epoch ms. */
export function resolveReleaseAnchorMs(order: ReleaseWindowOrder): number | null {
  const createdAt = toMs(order.created_at);
  if (order.payment_method === 'cod') return createdAt;
  // coalesce(paid_at, created_at): legacy paid rows predate the paid_at column.
  return toMs(order.paid_at) ?? createdAt;
}

/** The instant the order becomes visible/acceptable to the owner, in epoch ms. */
export function resolveReleaseAtMs(
  order: ReleaseWindowOrder,
  windowSeconds: number,
): number | null {
  const anchor = resolveReleaseAnchorMs(order);
  if (anchor === null) return null;
  const seconds = Number.isFinite(windowSeconds) ? Math.max(0, windowSeconds) : 0;
  return anchor + seconds * 1000;
}

/** Released exactly at the boundary: 29.9 s no, 30.0 s yes. */
export function isReleasedToOwner(
  order: ReleaseWindowOrder,
  windowSeconds: number,
  nowMs: number = Date.now(),
): boolean {
  const releaseAt = resolveReleaseAtMs(order, windowSeconds);
  return releaseAt !== null && nowMs >= releaseAt;
}
