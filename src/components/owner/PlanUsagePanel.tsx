'use client';

import { useEffect, useState } from 'react';
import { getMonthlyUsage, type MonthlyUsageData, type MonthlyUsageResult } from '@/app/actions/usageActions';
import { getIstBillingMonthLabel } from '@/lib/plans';

interface PlanUsagePanelProps {
  initial?: MonthlyUsageResult;
}

export default function PlanUsagePanel({ initial }: PlanUsagePanelProps) {
  const [usage, setUsage] = useState<MonthlyUsageData | null>(initial?.success ? initial.data ?? null : null);
  const [failed, setFailed] = useState(initial ? !initial.success : false);

  useEffect(() => {
    if (initial) return;
    let live = true;
    getMonthlyUsage()
      .then((res) => {
        if (!live) return;
        if (res.success && res.data) setUsage(res.data);
        else setFailed(true);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [initial]);

  if (failed) {
    return (
      <p className="text-sm font-bold text-slate-400">
        Usage unavailable right now. Refresh to retry.
      </p>
    );
  }
  if (!usage) {
    return <p className="text-sm font-bold text-slate-400">Loading plan…</p>;
  }

  const monthLabel = getIstBillingMonthLabel();
  const renewalSoon = usage.daysUntilExpiry !== null && usage.daysUntilExpiry <= 3;
  const inGrace = usage.licenseState === 'grace';
  const totalDue = usage.priceINR !== null ? usage.priceINR + usage.overageChargeINR : null;

  return (
    <div className="space-y-6 max-w-3xl" data-testid="plan-usage-panel">
      <h1 className="font-heading text-3xl font-bold tracking-tight text-slate-900">My Plan</h1>

      {/* Plan card */}
      <section
        data-testid="plan-card"
        className="bg-white border border-slate-200 rounded-[2rem] p-6"
      >
        <p className="text-xs font-semibold uppercase tracking-[0.08em] text-slate-400">
          Current plan
        </p>
        <p className="text-2xl font-semibold text-slate-900 mt-1">{usage.planName}</p>
        <p className="text-sm font-semibold text-slate-500 mt-1">
          {usage.priceINR !== null ? `₹${usage.priceINR} / month` : 'Custom pricing'}
          {' · '}
          {usage.unlimited
            ? usage.planId === 'pro'
              ? 'Unlimited orders (fair use 10,000/mo)'
              : 'Unlimited orders'
            : `${usage.includedOrders} orders included`}
        </p>
        {usage.priceLocked && (
          <p className="mt-3 text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-100 rounded-2xl px-3 py-1 inline-block">
            {`Founding member — price locked at ₹${usage.priceINR}/month`}
          </p>
        )}
      </section>

      {/* Usage card */}
      <section
        data-testid="usage-card"
        className="bg-white border border-slate-200 rounded-[2rem] p-6"
      >
        <p className="text-xs font-semibold uppercase tracking-[0.08em] text-slate-400">
          This billing month
        </p>
        <p className="text-3xl font-semibold text-slate-900 mt-1">
          {usage.unlimited
            ? `${usage.ordersUsed} orders this month`
            : `${usage.ordersUsed} / ${usage.includedOrders}`}
        </p>
        {!usage.unlimited && (
          <p className="text-xs font-semibold uppercase tracking-[0.08em] text-slate-400">
            orders this month
          </p>
        )}
        {usage.overageOrders > 0 && (
          <p className="text-sm font-bold text-amber-600 mt-2">
            {`${usage.ordersUsed} orders — ${usage.overageOrders} over plan (₹${usage.overageChargeINR})`}
          </p>
        )}
        <p className="text-sm font-semibold text-slate-400 mt-2">
          {`Day ${usage.istDay} of ${usage.istDaysInMonth} · ${monthLabel}`}
        </p>
      </section>

      {/* Statement card — manual UPI, only when the plan price is known */}
      {usage.priceINR !== null && (
        <section
          data-testid="statement-card"
          className="bg-white border border-slate-200 rounded-[2rem] p-6"
        >
          <p className="text-xs font-semibold uppercase tracking-[0.08em] text-slate-400">
            {`${monthLabel} statement — pay by manual UPI`}
          </p>
          <ul className="mt-3 text-sm font-semibold text-slate-600 space-y-1">
            <li>{`Plan — ₹${usage.priceINR}`}</li>
            <li>{`Extra orders — ${usage.overageOrders} × ₹2.50 = ₹${usage.overageChargeINR}`}</li>
            <li className="text-base font-semibold text-slate-900">
              {`Total due — ₹${totalDue}`}
            </li>
          </ul>
          <p className="text-xs font-bold text-slate-400 mt-3">
            You are never blocked for extra orders — extra orders at just ₹2.50 each.
          </p>
        </section>
      )}

      {/* Renewal notice */}
      {renewalSoon && (
        <p
          data-testid="renewal-notice"
          className="text-sm font-bold text-amber-700 bg-amber-50 border border-amber-100 rounded-2xl px-4 py-3"
        >
          {inGrace
            ? `Plan expired — inside the grace period. ${usage.priceINR !== null ? `Pay ₹${usage.priceINR} now to restore services.` : 'Contact platform to renew.'}`
            : `Renewal due in ${usage.daysUntilExpiry} ${usage.daysUntilExpiry === 1 ? 'day' : 'days'} — ${usage.priceINR !== null ? `pay ₹${usage.priceINR} to keep the menu online.` : 'contact platform to renew.'}`}
        </p>
      )}
    </div>
  );
}
