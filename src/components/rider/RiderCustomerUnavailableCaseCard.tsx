'use client';

import { useEffect, useState } from 'react';
import { getRiderCustomerUnavailableCase } from '@/app/actions/riderActions';
import type { CustomerUnavailableCaseView } from '@/lib/customerUnavailable';

interface RiderCustomerUnavailableCaseCardProps {
  orderId: string;
  sessionToken: string;
}

/**
 * #216: rider-facing review of their own customer-unavailable case after
 * resolution (status, wait/alert, attempts, evidence link until purged).
 */
export default function RiderCustomerUnavailableCaseCard({
  orderId,
  sessionToken,
}: RiderCustomerUnavailableCaseCardProps) {
  const [view, setView] = useState<CustomerUnavailableCaseView | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await getRiderCustomerUnavailableCase(sessionToken, orderId);
        if (active && res.success && res.data) setView(res.data);
      } catch {
        // Review card is supplementary to the handback flow.
      }
    })();
    return () => {
      active = false;
    };
  }, [orderId, sessionToken]);

  if (!view) return null;
  const evidence = view.evidence;

  return (
    <div
      data-testid={`rider-cu-case-${orderId}`}
      className="mt-4 rounded-xl bg-[#252525] border border-[#363636] p-3 space-y-2 text-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-white">Customer-unavailable case</span>
        <span
          data-testid={`rider-cu-status-${orderId}`}
          className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wide bg-[#E23744]/20 text-[#E23744]"
        >
          {view.status} · {view.outcome ?? 'pending'}
        </span>
      </div>
      <div className="flex justify-between gap-2 text-[#9C9C9C]">
        <span>Call attempts</span>
        <span data-testid={`rider-cu-attempts-${orderId}`}>{view.attempts.length}</span>
      </div>
      <div className="flex justify-between gap-2 text-[#9C9C9C]">
        <span>Restaurant alert</span>
        <span data-testid={`rider-cu-alert-${orderId}`}>
          {view.alert.state === 'sent'
            ? 'Sent'
            : view.alert.state === 'queued'
              ? `Queued (attempts: ${view.alert.attempts})`
              : `Not sent${view.alert.last_error ? ` — ${view.alert.last_error}` : ''}`}
        </span>
      </div>
      <div data-testid={`rider-cu-evidence-${orderId}`}>
        {evidence?.available && evidence.signed_url ? (
          <a
            href={evidence.signed_url}
            target="_blank"
            rel="noopener noreferrer"
            data-testid={`rider-cu-evidence-link-${orderId}`}
            className="text-[#3AB757] font-bold underline text-[11px]"
          >
            View evidence screenshot (signed link expires in {evidence.signed_url_expires_in ?? 60}s)
          </a>
        ) : evidence?.purged ? (
          <p data-testid={`rider-cu-evidence-purged-${orderId}`} className="text-[11px] text-[#9C9C9C]">
            Evidence purged after resolution
          </p>
        ) : (
          <p data-testid={`rider-cu-evidence-none-${orderId}`} className="text-[11px] text-[#9C9C9C]">
            No evidence uploaded
          </p>
        )}
      </div>
    </div>
  );
}
