export const ORDER_STALE_GRACE_MINUTES = 15;

export interface StaleOrderCandidate {
  prep_deadline?: string | null;
  created_at?: string | null;
}

export function isOrderStale(
  order: StaleOrderCandidate,
  nowMs: number = Date.now()
): boolean {
  if (order.prep_deadline) {
    const deadlineMs = new Date(order.prep_deadline).getTime();
    if (!Number.isNaN(deadlineMs)) {
      return nowMs > deadlineMs + ORDER_STALE_GRACE_MINUTES * 60 * 1000;
    }
  }
  if (order.created_at) {
    const createdMs = new Date(order.created_at).getTime();
    if (!Number.isNaN(createdMs)) {
      // Fallback if prep_deadline was never set: 30 min default prep + grace
      return nowMs > createdMs + (30 + ORDER_STALE_GRACE_MINUTES) * 60 * 1000;
    }
  }
  return false;
}
