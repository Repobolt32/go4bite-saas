// Single source of truth for the owner-dashboard order search filter.
//
// The `?q=` filter used to live ONLY in the server page component while the
// client's 5s poll called getOrdersForOwner() with no arguments — so every
// poll replaced the filtered list with the unfiltered latest 50 (search
// "died" 5s after typing). The filter now lives here and is applied by BOTH
// the page's initial query and the server action's poll query.

export const ORDER_SEARCH_MAX_LENGTH = 64;

interface SearchableOrder {
  customer_phone: string | null;
  customer_name: string | null;
  friendly_id: string | null;
}

// PostgREST `.or(...)` treats commas and parens as clause delimiters, so a
// raw query containing them corrupts the filter (mild filter-injection
// smell). Strip them plus surrounding whitespace; cap length.
export function sanitizeOrderSearchQuery(query: string | null | undefined): string {
  if (!query) return '';
  return query
    .trim()
    .replace(/[,()]/g, '')
    .slice(0, ORDER_SEARCH_MAX_LENGTH);
}

// The exact clause both the page and getOrdersForOwner() apply.
// Sanitizes defensively so direct callers can't corrupt the filter.
export function buildOrderSearchOrClause(query: string | null | undefined): string {
  const q = sanitizeOrderSearchQuery(query);
  return `customer_phone.ilike.%${q}%,customer_name.ilike.%${q}%,friendly_id.ilike.%${q}%`;
}

// Client-side equivalent for gating realtime inserts into a filtered list:
// only rows matching the active query may be prepended.
export function matchesOrderSearch(order: SearchableOrder, query: string | null | undefined): boolean {
  const q = sanitizeOrderSearchQuery(query).toLowerCase();
  if (!q) return true;
  return (
    (order.customer_phone || '').toLowerCase().includes(q) ||
    (order.customer_name || '').toLowerCase().includes(q) ||
    (order.friendly_id || '').toLowerCase().includes(q)
  );
}
