'use client';

import { useCallback, useEffect, useState } from 'react';
import { Bike, Check, Clock, AlertCircle } from 'lucide-react';
import { getWeeklyRiderPayouts } from '@/app/actions/ownerActions';
import { settleWeeklyPayout } from '@/app/actions/settlementActions';
import { getCurrentWeekRange } from '@/lib/weekRange';

interface RiderPayout {
  riderId: string;
  riderName: string;
  riderPhone: string;
  isOnline?: boolean | null;
  weekDeliveries: number;
  weekDeliveryFees: number;
  deliveredEarnings?: number;
  deliveredBasePay?: number;
  deliveredReturnPay?: number;
  deliveredPeakPay?: number;
  cancelledLegEarnings?: number;
  weekPickupPay: number;
  weekBonus: number;
  weekTotalDue: number;
  penaltyTotal: number;
  isSettled?: boolean;
  settledAmount?: number;
  settledAt?: string | null;
  balance: number;
  hasPayableActivity: boolean;
}

function earningsComponents(payout: RiderPayout): {
  basePay: number;
  returnPay: number;
  peakPay: number;
  cancelled: number;
} {
  return {
    basePay: payout.deliveredBasePay ?? payout.deliveredEarnings ?? payout.weekDeliveryFees ?? 0,
    returnPay: payout.deliveredReturnPay ?? 0,
    peakPay: payout.deliveredPeakPay ?? 0,
    cancelled: payout.cancelledLegEarnings ?? 0,
  };
}

function formatCurrency(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount);
}

export default function RiderPayoutsPanel() {
  const [payouts, setPayouts] = useState<RiderPayout[]>([]);
  const [loading, setLoading] = useState(true);
  const [settlingId, setSettlingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [weekRange, setWeekRange] = useState<{ weekStart: string; weekEnd: string } | null>(null);

  useEffect(() => {
    setWeekRange(getCurrentWeekRange());
  }, []);

  const loadPayouts = useCallback(async () => {
    const res = await getWeeklyRiderPayouts();
    if (!res || !res.success) {
      setError(res?.error ?? 'Could not load rider payouts');
      setLoading(false);
      return;
    }
    setPayouts(res.data ?? []);
    setError(null);
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadPayouts();
    const interval = setInterval(() => {
      if (!document.hidden) void loadPayouts();
    }, 15_000);
    const onVisible = () => {
      if (!document.hidden) void loadPayouts();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [loadPayouts]);

  const handleSettle = async (payout: RiderPayout) => {
    const { weekStart: activeWeekStart, weekEnd: activeWeekEnd } =
      weekRange ?? getCurrentWeekRange();
    const balance = payout.balance ?? (payout.weekTotalDue - (payout.settledAmount ?? 0));
    const remaining = Math.max(0, balance);
    if (remaining <= 0) {
      setError('Already settled for this window');
      return;
    }
    if (!confirm(`Settle ${payout.riderName} — remaining ${formatCurrency(remaining)} due this week?`)) {
      return;
    }

    setSettlingId(payout.riderId);
    setError(null);

    const result = await settleWeeklyPayout({
      riderId: payout.riderId,
      weekStart: activeWeekStart,
      weekEnd: activeWeekEnd,
      notes: notes[payout.riderId] || undefined,
    });

    if (!result.success) {
      setError(result.error || 'Failed to settle');
    } else {
      await loadPayouts();
    }
    setSettlingId(null);
  };

  if (loading) {
    return (
      <div className="glass-card p-6 animate-pulse">
        <div className="h-5 w-48 bg-slate-200 rounded mb-4" />
        <div className="h-32 bg-slate-100 rounded-xl" />
      </div>
    );
  }

  if (payouts.length === 0) {
    return (
      <section className="glass-card p-12 text-center">
        {error && (
          <div
            data-testid="payouts-error"
            className="mx-auto mb-4 max-w-md p-3 bg-red-50 border border-red-200 rounded-lg flex items-center justify-center gap-2 text-red-700 text-xs font-bold"
          >
            <AlertCircle size={14} /> {error}
          </div>
        )}
        <Bike size={32} className="mx-auto text-slate-300 mb-3" />
        <p className="text-sm font-bold text-slate-400">No rider payouts this week</p>
        <p className="text-xs text-slate-300 mt-1 max-w-md mx-auto leading-relaxed">
          The table lists only orders delivered by an assigned rider this week (Mon–Sun IST).
          Self-dispatched and Rapido orders have no rider payout and never appear here.
        </p>
      </section>
    );
  }

  const totals = payouts.reduce(
    (acc, p) => {
      const components = earningsComponents(p);
      return {
        deliveries: acc.deliveries + p.weekDeliveries,
        basePay: acc.basePay + components.basePay,
        returnPay: acc.returnPay + components.returnPay,
        peakPay: acc.peakPay + components.peakPay,
        cancelled: acc.cancelled + components.cancelled,
        pickupPay: acc.pickupPay + p.weekPickupPay,
        bonus: acc.bonus + p.weekBonus,
        penalties: acc.penalties + (p.penaltyTotal ?? 0),
        balance: acc.balance + (p.balance ?? 0),
        total: acc.total + p.weekTotalDue,
      };
    },
    { deliveries: 0, basePay: 0, returnPay: 0, peakPay: 0, cancelled: 0, pickupPay: 0, bonus: 0, penalties: 0, balance: 0, total: 0 }
  );

  return (
    <section className="glass-card overflow-hidden">
      <div className="p-6 border-b border-slate-100">
        <h3 className="text-sm font-semibold text-slate-400 uppercase tracking-[0.08em] flex items-center gap-3">
          <Bike size={16} /> Rider Payouts (This Week)
        </h3>
      </div>

      {error && (
        <div
          data-testid="payouts-error"
          className="mx-6 mt-4 p-3 bg-red-50 border border-red-200 rounded-lg flex items-center gap-2 text-red-700 text-xs font-bold"
        >
          <AlertCircle size={14} /> {error}
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full">
          <thead>
            <tr className="border-b border-slate-100">
              <th className="text-left px-6 py-3 text-[10px] font-semibold uppercase tracking-wide text-slate-400">Rider</th>
              <th className="text-right px-4 py-3 text-[10px] font-semibold uppercase tracking-wide text-slate-400">Orders</th>
              <th className="text-right px-4 py-3 text-[10px] font-semibold uppercase tracking-wide text-slate-400">Base pay</th>
              <th className="text-right px-4 py-3 text-[10px] font-semibold uppercase tracking-wide text-slate-400">Return pay</th>
              <th className="text-right px-4 py-3 text-[10px] font-semibold uppercase tracking-wide text-slate-400">Peak pay</th>
              <th className="text-right px-4 py-3 text-[10px] font-semibold uppercase tracking-wide text-slate-400">Cancelled</th>
              <th className="text-right px-4 py-3 text-[10px] font-semibold uppercase tracking-wide text-slate-400">Pickup</th>
              <th className="text-right px-4 py-3 text-[10px] font-semibold uppercase tracking-wide text-slate-400">Bonus</th>
              <th className="text-right px-4 py-3 text-[10px] font-semibold uppercase tracking-wide text-slate-400">Penalty</th>
              <th className="text-right px-6 py-3 text-[10px] font-semibold uppercase tracking-wide text-slate-400">Balance</th>
              <th className="text-center px-4 py-3 text-[10px] font-semibold uppercase tracking-wide text-slate-400">Action</th>
            </tr>
          </thead>
          <tbody>
            {payouts.map((p, idx) => {
              const isSettled = p.isSettled || false;
              const components = earningsComponents(p);
              return (
                <tr key={p.riderId} className={`border-b border-slate-50 last:border-0 ${idx % 2 === 0 ? 'bg-white' : 'bg-slate-50/50'}`}>
                  <td className="px-6 py-3">
                    <p className="text-sm font-bold text-slate-800">
                      {p.riderName}{' '}
                      {p.isOnline === false && (
                        <span className="inline-flex items-center text-[9px] font-semibold uppercase tracking-wide text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full align-middle">
                          Offline
                        </span>
                      )}
                    </p>
                    <p className="text-[10px] text-slate-400 font-bold">{p.riderPhone}</p>
                  </td>
                  <td className="text-right px-4 py-3 text-sm font-bold text-slate-600">{p.weekDeliveries}</td>
                  <td data-testid={`base-pay-${p.riderId}`} className="text-right px-4 py-3 text-sm font-bold text-slate-600">
                    {formatCurrency(components.basePay)}
                  </td>
                  <td data-testid={`return-pay-${p.riderId}`} className="text-right px-4 py-3 text-sm font-bold text-slate-600">
                    {formatCurrency(components.returnPay)}
                  </td>
                  <td data-testid={`peak-pay-${p.riderId}`} className="text-right px-4 py-3 text-sm font-bold text-slate-600">
                    {formatCurrency(components.peakPay)}
                  </td>
                  <td data-testid={`cancelled-${p.riderId}`} className="text-right px-4 py-3 text-sm font-bold text-slate-600">
                    {formatCurrency(components.cancelled)}
                  </td>
                  <td className="text-right px-4 py-3 text-sm font-bold text-slate-600">{formatCurrency(p.weekPickupPay)}</td>
                  <td className="text-right px-4 py-3 text-sm font-bold text-emerald-600">{formatCurrency(p.weekBonus)}</td>
                  <td data-testid={`penalty-${p.riderId}`} className="text-right px-4 py-3 text-sm font-bold text-slate-600">
                    {formatCurrency(p.penaltyTotal ?? 0)}
                  </td>
                  <td data-testid={`balance-${p.riderId}`} className="text-right px-6 py-3 text-sm font-semibold text-slate-900">
                    {formatCurrency(p.balance ?? (p.weekTotalDue - (p.settledAmount ?? 0)))}
                    {p.settledAmount ? (
                      <span className="block text-xs font-medium text-slate-400">
                        {formatCurrency(p.settledAmount)} paid
                      </span>
                    ) : null}
                  </td>
                  <td className="text-center px-4 py-3">
                    {isSettled ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-emerald-600 bg-emerald-50 px-3 py-1.5 rounded-full">
                        <Check size={12} /> Settled
                      </span>
                    ) : (
                      <div className="flex items-center gap-2 justify-center">
                        <input
                          type="text"
                          placeholder="Note"
                          value={notes[p.riderId] || ''}
                          onChange={(e) => setNotes({ ...notes, [p.riderId]: e.target.value })}
                          className="w-20 sm:w-28 text-xs px-2 py-1.5 border border-slate-200 rounded focus:outline-none focus:border-primary"
                        />
                        <button
                          onClick={() => handleSettle(p)}
                          disabled={
                            settlingId === p.riderId ||
                            !p.hasPayableActivity ||
                            (p.balance != null ? p.balance <= 0.01 : (p.weekTotalDue - (p.settledAmount ?? 0)) <= 0.01)
                          }
                          className="inline-flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-white bg-primary hover:bg-primary/90 px-3 py-1.5 rounded-full disabled:opacity-50 transition-colors"
                        >
                          {settlingId === p.riderId ? (
                            <Clock size={12} className="animate-spin" />
                          ) : (
                            <Check size={12} />
                          )}
                          Settle
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="bg-slate-50 border-t-2 border-slate-200">
              <td className="px-6 py-3 text-xs font-semibold text-slate-600 uppercase">Total</td>
              <td className="text-right px-4 py-3 text-xs font-semibold text-slate-600">{totals.deliveries}</td>
              <td className="text-right px-4 py-3 text-xs font-semibold text-slate-600">{formatCurrency(totals.basePay)}</td>
              <td className="text-right px-4 py-3 text-xs font-semibold text-slate-600">{formatCurrency(totals.returnPay)}</td>
              <td className="text-right px-4 py-3 text-xs font-semibold text-slate-600">{formatCurrency(totals.peakPay)}</td>
              <td className="text-right px-4 py-3 text-xs font-semibold text-slate-600">{formatCurrency(totals.cancelled)}</td>
              <td className="text-right px-4 py-3 text-xs font-semibold text-slate-600">{formatCurrency(totals.pickupPay)}</td>
              <td className="text-right px-4 py-3 text-xs font-semibold text-emerald-600">{formatCurrency(totals.bonus)}</td>
              <td className="text-right px-4 py-3 text-xs font-semibold text-slate-600">{formatCurrency(totals.penalties)}</td>
              <td className="text-right px-6 py-3 text-sm font-semibold text-slate-900">{formatCurrency(totals.balance)}</td>
              <td className="px-4 py-3" />
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}
