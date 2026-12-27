'use client';

import Link from 'next/link';

/**
 * #148: rider base pay is configured per tenant independently of the
 * customer's delivery charge under Delivery & fees.
 */
export default function PayoutSettingsForm() {
  return (
    <div className="max-w-xl space-y-3 bg-white p-6 rounded-2xl border border-slate-200">
      <h2 className="font-heading text-xl font-bold tracking-tight text-slate-900">Rider payout</h2>
      <p className="text-sm text-slate-500">
        Rider base pay is configured independently of customer delivery charges. Set the
        per-started-kilometre rider base rate under{' '}
        <Link href="/admin/settings?tab=delivery" className="font-bold text-primary">
          Delivery &amp; fees
        </Link>
        .
      </p>
    </div>
  );
}
