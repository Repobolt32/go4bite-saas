'use client';

import Link from 'next/link';

/**
 * S2-02: rider pay is no longer a separate deployment-global formula. It is
 * exactly the customer's delivery fee, set per tenant under Delivery & fees.
 * This component is kept as an informational surface for the old tab.
 */
export default function PayoutSettingsForm() {
  return (
    <div className="max-w-xl space-y-3 bg-white p-6 rounded-2xl border border-slate-200">
      <h2 className="font-heading text-xl font-bold tracking-tight text-slate-900">Rider payout</h2>
      <p className="text-sm text-slate-500">
        The rider&apos;s pay equals the customer&apos;s delivery fee — one number, with no separate
        payout formula. Set the per-started-kilometre rate under{' '}
        <Link href="/admin/settings?tab=delivery" className="font-bold text-primary">
          Delivery &amp; fees
        </Link>
        .
      </p>
    </div>
  );
}
