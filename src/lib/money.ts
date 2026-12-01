/**
 * Shared Indian Rupee (INR) currency formatting.
 * Matches OrderTracker presentation: ₹ prefix, up to 2 decimal places, stripped trailing .00.
 */
export function formatINR(amount: number): string {
  const n = Number(amount);
  if (!Number.isFinite(n)) return '₹0';
  return `₹${(Math.round(n * 100) / 100).toFixed(2).replace(/\.00$/, '')}`;
}
