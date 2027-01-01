'use client';

import { BarChart3, ShoppingBag, IndianRupee, TrendingUp, ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DailyReport } from '@/app/actions/reportActions';
import { getDailyReport } from '@/app/actions/reportActions';
import ReportRangePicker from '@/components/admin/ReportRangePicker';
import { formatReportRangeHeading } from '@/lib/reportRange';
import { formatReportDate } from '@/lib/weekRange';

interface ReportsClientProps {
  initialData?: DailyReport;
  error?: string;
}

const statusColors: Record<string, string> = {
  confirmed: 'bg-red-50 text-red-600 border-red-200',
  preparing: 'bg-yellow-50 text-yellow-600 border-yellow-100',
  ready: 'bg-amber-50 text-amber-600 border-amber-100',
  out_for_delivery: 'bg-orange-50 text-orange-600 border-orange-100',
  delivered: 'bg-green-50 text-green-600 border-green-100',
  cancelled: 'bg-gray-50 text-gray-500 border-gray-200',
};

function formatCurrency(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount);
}

function formatDate(dateStr: string): string {
  return formatReportDate(dateStr);
}

function SkeletonCard() {
  return (
    <div className="glass-card p-6 animate-pulse">
      <div className="h-3 w-20 bg-slate-200 rounded mb-3" />
      <div className="h-8 w-28 bg-slate-200 rounded mb-2" />
      <div className="h-3 w-16 bg-slate-200 rounded" />
    </div>
  );
}

function SkeletonTable() {
  return (
    <div className="glass-card p-6 animate-pulse">
      <div className="h-5 w-40 bg-slate-200 rounded mb-6" />
      {[...Array(7)].map((_, i) => (
        <div key={i} className="flex gap-4 mb-3">
          <div className="h-4 w-24 bg-slate-200 rounded" />
          <div className="h-4 w-16 bg-slate-200 rounded" />
          <div className="h-4 w-20 bg-slate-200 rounded" />
        </div>
      ))}
    </div>
  );
}

export default function ReportsClient({ initialData, error }: ReportsClientProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const urlStart = searchParams?.get('start') ?? undefined;
  const urlEnd = searchParams?.get('end') ?? undefined;
  const searchKey = `${urlStart ?? ''}|${urlEnd ?? ''}`;

  const [data, setData] = useState<DailyReport | undefined>(initialData);
  const [loading, setLoading] = useState(!initialData && !error);
  const [updating, setUpdating] = useState(false);
  const [errorMsg, setErrorMsg] = useState(error);

  const requestIdRef = useRef(0);
  const prevInitialRef = useRef({ initialData, error });
  const prevSearchKeyRef = useRef(searchKey);
  const lastPushedKeyRef = useRef<string | null>(null);

  const fetchRange = useCallback(async (input?: { start?: string; end?: string }) => {
    const reqId = ++requestIdRef.current;
    setUpdating(true);
    try {
      const result = await getDailyReport(input);
      if (requestIdRef.current !== reqId) return;
      if (result.success) {
        setData(result.data);
        setErrorMsg(undefined);
      } else {
        setErrorMsg(result.error);
      }
    } catch (err) {
      if (requestIdRef.current !== reqId) return;
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load reports');
    } finally {
      if (requestIdRef.current === reqId) {
        setUpdating(false);
      }
    }
  }, []);

  useEffect(() => {
    if (initialData || error) return;

    const reqId = ++requestIdRef.current;
    setLoading(true);
    const input = urlStart || urlEnd ? { start: urlStart, end: urlEnd } : undefined;
    getDailyReport(input)
      .then((result) => {
        if (requestIdRef.current !== reqId) return;
        if (result.success) {
          setData(result.data);
        } else {
          setErrorMsg(result.error);
        }
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (requestIdRef.current !== reqId) return;
        setErrorMsg(err instanceof Error ? err.message : 'Failed to load reports');
        setLoading(false);
      });
    // Initial load only; subsequent URL changes are handled by the searchKey effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (
      prevInitialRef.current.initialData === initialData &&
      prevInitialRef.current.error === error
    ) {
      return;
    }
    prevInitialRef.current = { initialData, error };
    prevSearchKeyRef.current = searchKey;
    lastPushedKeyRef.current = null;
    requestIdRef.current += 1;
    setData(initialData);
    setErrorMsg(error);
    setLoading(false);
    setUpdating(false);
  }, [initialData, error, searchKey]);

  useEffect(() => {
    if (prevSearchKeyRef.current === searchKey) return;
    prevSearchKeyRef.current = searchKey;
    if (lastPushedKeyRef.current === searchKey) {
      lastPushedKeyRef.current = null;
      return;
    }
    void fetchRange(urlStart || urlEnd ? { start: urlStart, end: urlEnd } : undefined);
  }, [searchKey, urlStart, urlEnd, fetchRange]);

  const handleRangeSelect = (range: { start: string; end: string }) => {
    const params = new URLSearchParams(searchParams?.toString() ?? '');
    params.set('start', range.start);
    params.set('end', range.end);
    const nextKey = `${range.start}|${range.end}`;
    lastPushedKeyRef.current = nextKey;
    prevSearchKeyRef.current = nextKey;
    const basePath = pathname || '/admin/reports';
    router.push(`${basePath}?${params.toString()}`, { scroll: false });
    void fetchRange(range);
  };

  if (loading) {
    return (
      <div className="space-y-8">
        <div>
          <div className="h-8 w-48 bg-slate-200 rounded mb-2 animate-pulse" />
          <div className="h-4 w-64 bg-slate-200 rounded animate-pulse" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[...Array(4)].map((_, i) => <SkeletonCard key={i} />)}
        </div>
        <SkeletonTable />
      </div>
    );
  }

  if (errorMsg) {
    return (
      <div className="space-y-6">
        <div className="flex items-center gap-4">
          <Link
            href="/admin/orders"
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-bold text-slate-500 hover:bg-slate-50 hover:text-slate-900 transition-all border border-slate-100"
          >
            <ArrowLeft size={18} /> Back
          </Link>
        </div>
        <div className="glass-card p-10 text-center">
          <BarChart3 size={48} className="mx-auto text-slate-300 mb-4" />
          <p className="text-lg font-bold text-slate-600 mb-2">Could not load reports</p>
          <p className="text-sm text-slate-400">{errorMsg}</p>
        </div>
      </div>
    );
  }

  const totals = data?.totals;
  const days = data?.days || [];
  const rangeLabel = data?.range ? formatReportRangeHeading(data.range.start, data.range.end) : '';

  const activeStatuses = totals?.ordersByStatus
    ? Object.entries(totals.ordersByStatus)
        .filter(([, count]) => count > 0)
        .sort((a, b) => b[1] - a[1])
    : [];

  return (
    <div className="space-y-8">
      {/* Page Header */}
      <div className="flex items-center justify-between flex-wrap gap-4">
        <div>
          <h1 className="font-heading text-3xl font-bold tracking-tight text-slate-900">Reports</h1>
          <p className="text-sm text-slate-400 font-bold mt-1">
            {rangeLabel
              ? `Sales overview and order statistics for ${rangeLabel}`
              : 'Sales overview and order statistics'}
          </p>
        </div>
        <div className="flex items-center flex-wrap gap-3">
          <ReportRangePicker
            start={data?.range?.start}
            end={data?.range?.end}
            onRangeSelect={handleRangeSelect}
          />
          <Link
            href="/admin/orders"
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-bold text-slate-500 hover:bg-slate-50 hover:text-slate-900 transition-all border border-slate-100 min-h-[44px]"
          >
            <ArrowLeft size={18} /> Back to Orders
          </Link>
        </div>
      </div>

      {/* Summary Cards - Hick's Law: 4 max, progressive disclosure */}
      <div className={`grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 transition-opacity ${updating ? 'opacity-60' : ''}`}>
        {/* Revenue - Von Restorff: largest, most prominent */}
        <div className="glass-card p-6 border-l-4 border-l-primary">
          <div className="flex items-center gap-3 mb-3">
            <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center">
              <IndianRupee size={20} className="text-primary" />
            </div>
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Revenue</span>
          </div>
          <p className="text-3xl font-semibold text-slate-900 tracking-tight">
            {formatCurrency(totals?.totalRevenue || 0)}
          </p>
          <p className="text-xs text-slate-400 font-bold mt-1">
            {rangeLabel ? `${rangeLabel} (excl. cancelled)` : 'Selected range (excl. cancelled)'}
          </p>
        </div>

        {/* Total Orders */}
        <div className="glass-card p-6">
          <div className="flex items-center gap-3 mb-3">
            <div className="w-10 h-10 rounded-xl bg-blue-50 flex items-center justify-center">
              <ShoppingBag size={20} className="text-blue-500" />
            </div>
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Orders</span>
          </div>
          <p className="text-3xl font-semibold text-slate-900 tracking-tight">
            {totals?.totalOrders || 0}
          </p>
          <p className="text-xs text-slate-400 font-bold mt-1">
            {rangeLabel ? `Total (${rangeLabel})` : 'Total in range'}
          </p>
        </div>

        {/* Delivered */}
        <div className="glass-card p-6">
          <div className="flex items-center gap-3 mb-3">
            <div className="w-10 h-10 rounded-xl bg-green-50 flex items-center justify-center">
              <TrendingUp size={20} className="text-green-500" />
            </div>
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Delivered</span>
          </div>
          <p className="text-3xl font-semibold text-green-600 tracking-tight">
            {totals?.ordersByStatus?.delivered || 0}
          </p>
          <p className="text-xs text-slate-400 font-bold mt-1">
            {rangeLabel ? `Completed (${rangeLabel})` : 'Completed orders'}
          </p>
        </div>

        {/* Cancelled */}
        <div className="glass-card p-6">
          <div className="flex items-center gap-3 mb-3">
            <div className="w-10 h-10 rounded-xl bg-red-50 flex items-center justify-center">
              <BarChart3 size={20} className="text-red-400" />
            </div>
            <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Cancelled</span>
          </div>
          <p className="text-3xl font-semibold text-red-500 tracking-tight">
            {totals?.ordersByStatus?.cancelled || 0}
          </p>
          <p className="text-xs text-slate-400 font-bold mt-1">
            {rangeLabel ? `Cancelled (${rangeLabel})` : 'Cancelled orders'}
          </p>
        </div>
      </div>

      {/* Status Breakdown - Miller's Law: chunked, scannable */}
      {activeStatuses.length > 0 && (
        <div className="glass-card p-6">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400 mb-4">
            {rangeLabel ? `Orders by Status — ${rangeLabel}` : 'Orders by Status'}
          </h2>
          <div className="flex flex-wrap gap-3">
            {activeStatuses.map(([status, count]) => (
              <span
                key={status}
                className={`px-4 py-2 rounded-xl text-xs font-semibold uppercase tracking-wide border ${statusColors[status] || statusColors.confirmed}`}
              >
                {status.replace(/_/g, ' ')}: {count}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Daily Table - Jakob's Law: standard data table pattern */}
      <div className="glass-card overflow-hidden">
        <div className="p-6 border-b border-slate-100">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400">
            {rangeLabel ? `Daily Breakdown — ${rangeLabel}` : 'Daily Breakdown'}
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="border-b border-slate-100">
                <th className="text-left px-6 py-4 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                  Date
                </th>
                <th className="text-right px-6 py-4 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                  Orders
                </th>
                <th className="text-right px-6 py-4 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                  Revenue
                </th>
                <th className="text-right px-6 py-4 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                  Rider Payout
                </th>
                <th className="text-right px-6 py-4 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                  Net Margin
                </th>
              </tr>
            </thead>
            <tbody>
              {days.map((day, idx) => (
                <tr
                  key={day.date}
                  className={`border-b border-slate-50 last:border-0 ${idx % 2 === 0 ? 'bg-white' : 'bg-slate-50/50'} hover:bg-primary/5 transition-colors`}
                >
                  <td className="px-6 py-4 text-sm font-bold text-slate-800">
                    {formatDate(day.date)}
                  </td>
                  <td className="px-6 py-4 text-sm font-bold text-slate-600 text-right">
                    {day.orderCount}
                  </td>
                  <td className="px-6 py-4 text-sm font-semibold text-slate-800 text-right">
                    {formatCurrency(day.revenue)}
                  </td>
                  <td className="px-6 py-4 text-sm font-bold text-amber-600 text-right">
                    {formatCurrency(day.riderPayout)}
                  </td>
                  <td className={`px-6 py-4 text-sm font-semibold text-right ${(day.netMargin || 0) >= 0 ? 'text-emerald-600' : 'text-red-500'}`}>
                    {formatCurrency(day.netMargin)}
                  </td>
                </tr>
              ))}
              {days.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-6 py-10 text-center text-sm text-slate-400 font-bold">
                    No data available
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
