'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Bike, ChevronDown, Moon, RefreshCw, Sun } from 'lucide-react';
import type {
  ActivityOrder,
  EarningsBucket,
  EarningsDay,
  PenaltyItem,
  RiderEarningsSummary,
} from '@/app/actions/riderActions';
import { getCurrentMonthRange, getCurrentWeekRange } from '@/lib/weekRange';
import { formatFriendlyId } from '@/lib/formatFriendlyId';
import { formatPayoutDate, getNextPayoutDate, getPayoutWeekday } from '@/lib/payout';
import { TimeoutError, withAbortTimeout } from '@/lib/withTimeout';
import WeeklyChart, { type ChartBar } from './WeeklyChart';

interface EarningsViewProps {
  riderId: string;
  sessionToken?: string;
  todayEarnings: number;
  todayDeliveries: number;
  todayDistanceKm: number;
}

type Tab = 'overview' | 'payout';
type Period = 'day' | 'week' | 'month';
type Theme = 'dark' | 'light';
type PayoutStatus = 'unsettled' | 'settled' | 'partial' | 'owes';

const THEME_KEY = 'rider-earnings-theme';
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const EARNINGS_REQUEST_TIMEOUT_MS = 10_000;
const EARNINGS_POLL_INTERVAL_MS = 60_000;
const EARNINGS_MAX_BACKOFF_MS = 300_000;

function isDocumentHidden(): boolean {
  return document.hidden || document.visibilityState === 'hidden';
}

type FetchEarningsResult =
  | { ok: true; data: RiderEarningsSummary }
  | { ok: false; error: string };

async function fetchRiderEarnings(
  riderId: string,
  sessionToken: string,
  signal: AbortSignal,
): Promise<FetchEarningsResult> {
  const { response, result } = await withAbortTimeout(
    async (abortSignal) => {
      const resp = await fetch(
        `/api/rider/earnings?riderId=${encodeURIComponent(riderId)}`,
        {
          headers: { Authorization: `Bearer ${sessionToken}` },
          cache: 'no-store',
          signal: abortSignal,
        },
      );
      let json: {
        success?: boolean;
        data?: RiderEarningsSummary;
        error?: string;
      } | null = null;
      try {
        json = (await resp.json()) as {
          success?: boolean;
          data?: RiderEarningsSummary;
          error?: string;
        };
      } catch {
        json = null;
      }
      return { response: resp, result: json };
    },
    EARNINGS_REQUEST_TIMEOUT_MS,
    'rider earnings history',
    signal,
  );
  if (signal.aborted) {
    throw new DOMException('The operation was aborted.', 'AbortError');
  }

  if (response.status === 401) {
    return { ok: false, error: 'Session expired. Please refresh or log in again.' };
  }

  if (!response.ok || !result?.success || !result.data) {
    return { ok: false, error: result?.error || 'Could not load earnings' };
  }

  return { ok: true, data: result.data };
}

function isAbortError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'name' in err &&
    (err as { name?: unknown }).name === 'AbortError'
  );
}

function formatCurrency(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(amount);
}

function formatSignedCurrency(amount: number, sign: '+' | '−'): string {
  return `${sign}${formatCurrency(Math.abs(amount))}`;
}

function formatDayMonth(dateStr: string): string {
  if (!dateStr) return '';
  const date = new Date(`${dateStr}T00:00:00+05:30`);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
  }).format(date);
}

function formatWeekRange(weekStart: string, weekEnd: string): string {
  if (!weekStart || !weekEnd) return '';
  const sameMonth = weekStart.slice(0, 7) === weekEnd.slice(0, 7);
  const startOptions: Intl.DateTimeFormatOptions = {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    day: 'numeric',
  };
  if (!sameMonth) startOptions.month = 'short';

  const start = new Intl.DateTimeFormat('en-IN', startOptions)
    .format(new Date(`${weekStart}T00:00:00+05:30`));
  const end = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(new Date(`${weekEnd}T00:00:00+05:30`));

  return `${start} – ${end}`;
}

function istDateKey(iso: string): string {
  return new Date(new Date(iso).getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

function istTodayKey(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

function formatRelativeTime(iso: string, now = Date.now()): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const minutes = Math.max(0, Math.floor((now - then) / 60000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return formatDayMonth(istDateKey(iso));
}

function emptyBucket(): EarningsBucket {
  return {
    deliveredEarnings: 0,
    cancelledEarnings: 0,
    otherEarnings: 0,
    penaltyTotal: 0,
    netTotal: 0,
    deliveries: 0,
  };
}

function sumBuckets(buckets: EarningsBucket[]): EarningsBucket {
  return buckets.reduce<EarningsBucket>((total, bucket) => ({
    deliveredEarnings: total.deliveredEarnings + bucket.deliveredEarnings,
    cancelledEarnings: total.cancelledEarnings + bucket.cancelledEarnings,
    otherEarnings: total.otherEarnings + bucket.otherEarnings,
    penaltyTotal: total.penaltyTotal + bucket.penaltyTotal,
    netTotal: total.netTotal + bucket.netTotal,
    deliveries: total.deliveries + bucket.deliveries,
  }), emptyBucket());
}

function grossIncome(bucket: EarningsBucket): number {
  return bucket.deliveredEarnings + bucket.cancelledEarnings + bucket.otherEarnings;
}

function penaltyLabel(reason: string | null): string {
  const trimmed = (reason ?? '').trim();
  if (!trimmed || /^\d+(\.\d+)?$/.test(trimmed)) return 'Food return penalty';
  return trimmed;
}

function inDateRange(dateKey: string, start: string, end: string): boolean {
  return start !== '' && end !== '' && dateKey >= start && dateKey <= end;
}

export default function EarningsView({ riderId, sessionToken }: EarningsViewProps) {
  const [data, setData] = useState<RiderEarningsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('overview');
  const [period, setPeriod] = useState<Period>('month');
  const [penaltyOpen, setPenaltyOpen] = useState(false);
  const [theme, setTheme] = useState<Theme>('dark');
  const [reloadKey, setReloadKey] = useState(0);
  const [weekRange, setWeekRange] = useState<{ weekStart: string; weekEnd: string } | null>(null);
  const [monthRange, setMonthRange] = useState<{ monthStart: string; monthEnd: string } | null>(null);
  const [todayKey, setTodayKey] = useState('');
  const [nextPayout, setNextPayout] = useState('');

  useEffect(() => {
    const stored = window.localStorage.getItem(THEME_KEY);
    if (stored === 'dark' || stored === 'light') setTheme(stored);
  }, []);

  useEffect(() => {
    setWeekRange(getCurrentWeekRange());
    setMonthRange(getCurrentMonthRange());
    setTodayKey(istTodayKey());
    setNextPayout(formatPayoutDate(getNextPayoutDate(getPayoutWeekday())));
  }, []);

  const isMountedRef = useRef(true);
  const activeControllerRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);
  const consecutiveFailuresRef = useRef(0);
  const nextPollAtRef = useRef(0);
  const dataRef = useRef<RiderEarningsSummary | null>(null);
  const errorRef = useRef<string | null>(null);
  const loadedRiderIdRef = useRef<string | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      activeControllerRef.current?.abort();
      activeControllerRef.current = null;
      inFlightRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!riderId || !sessionToken) {
      activeControllerRef.current?.abort();
      activeControllerRef.current = null;
      inFlightRef.current = false;
      consecutiveFailuresRef.current = 0;
      nextPollAtRef.current = 0;
      loadedRiderIdRef.current = null;
      dataRef.current = null;
      errorRef.current = 'Could not load earnings';
      setData(null);
      setError('Could not load earnings');
      setLoading(false);
      return;
    }

    const preserveExistingData =
      loadedRiderIdRef.current === riderId && dataRef.current !== null;

    activeControllerRef.current?.abort();
    const controller = new AbortController();
    activeControllerRef.current = controller;
    inFlightRef.current = true;
    consecutiveFailuresRef.current = 0;
    nextPollAtRef.current = 0;
    errorRef.current = null;
    setError(null);
    if (!preserveExistingData) {
      loadedRiderIdRef.current = null;
      dataRef.current = null;
      setLoading(true);
      setData(null);
    }

    (async () => {
      try {
        const result = await fetchRiderEarnings(riderId, sessionToken, controller.signal);
        if (!isMountedRef.current || activeControllerRef.current !== controller || controller.signal.aborted) {
          return;
        }

        if (!result.ok) {
          if (!preserveExistingData) {
            errorRef.current = result.error;
            setError(result.error);
          }
          setLoading(false);
          return;
        }

        consecutiveFailuresRef.current = 0;
        nextPollAtRef.current = 0;
        loadedRiderIdRef.current = riderId;
        dataRef.current = result.data;
        errorRef.current = null;
        setData(result.data);
        setLoading(false);
      } catch (err) {
        if (!isMountedRef.current || activeControllerRef.current !== controller) return;
        if (controller.signal.aborted || isAbortError(err)) return;
        if (!preserveExistingData) {
          const message = err instanceof TimeoutError
            ? 'Earnings request timed out. Tap Retry to try again.'
            : 'Could not load earnings';
          errorRef.current = message;
          setError(message);
        }
        setLoading(false);
      } finally {
        if (activeControllerRef.current === controller) {
          activeControllerRef.current = null;
          inFlightRef.current = false;
        }
      }
    })();

    return () => {
      controller.abort();
      if (activeControllerRef.current === controller) {
        activeControllerRef.current = null;
        inFlightRef.current = false;
      }
    };
  }, [riderId, sessionToken, reloadKey]);

  // The owner can settle this week while the rider keeps the app open. Poll
  // quietly (never over the loading skeleton) and catch up immediately when
  // the app becomes visible again, so a new settlement needs no relaunch.
  useEffect(() => {
    if (!riderId || !sessionToken) return;

    const recordPollFailure = () => {
      consecutiveFailuresRef.current += 1;
      const delayMs = Math.min(
        EARNINGS_POLL_INTERVAL_MS * 2 ** consecutiveFailuresRef.current,
        EARNINGS_MAX_BACKOFF_MS,
      );
      nextPollAtRef.current = Date.now() + delayMs;
    };

    const runBackgroundRefresh = () => {
      if (isDocumentHidden()) return;
      if (inFlightRef.current || activeControllerRef.current !== null) return;
      const controller = new AbortController();
      activeControllerRef.current = controller;
      inFlightRef.current = true;
      void fetchRiderEarnings(riderId, sessionToken, controller.signal)
        .then((result) => {
          if (!isMountedRef.current || activeControllerRef.current !== controller || controller.signal.aborted) {
            return;
          }
          if (!result.ok) {
            recordPollFailure();
            return;
          }
          consecutiveFailuresRef.current = 0;
          nextPollAtRef.current = 0;
          dataRef.current = result.data;
          errorRef.current = null;
          setData(result.data);
          setError(null);
          setLoading(false);
        })
        .catch((err) => {
          if (!isMountedRef.current || activeControllerRef.current !== controller) return;
          if (controller.signal.aborted || isAbortError(err)) return;
          recordPollFailure();
        })
        .finally(() => {
          if (activeControllerRef.current === controller) {
            activeControllerRef.current = null;
            inFlightRef.current = false;
          }
        });
    };

    const onPollTick = () => {
      if (
        isDocumentHidden() ||
        inFlightRef.current ||
        activeControllerRef.current !== null ||
        Date.now() < nextPollAtRef.current ||
        (errorRef.current !== null && dataRef.current === null)
      ) {
        return;
      }
      runBackgroundRefresh();
    };

    const onVisibilityChange = () => {
      if (isDocumentHidden()) return;
      runBackgroundRefresh();
    };

    const interval = setInterval(onPollTick, EARNINGS_POLL_INTERVAL_MS);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      activeControllerRef.current?.abort();
      activeControllerRef.current = null;
      inFlightRef.current = false;
    };
  }, [riderId, sessionToken]);

  const weekDays: EarningsDay[] = useMemo(() => data?.weekDays ?? [], [data]);
  const monthWeeks = useMemo(() => data?.monthWeeks ?? [], [data]);
  const penalties = useMemo(() => data?.penalties ?? [], [data]);
  const recentOrders = useMemo(() => data?.recentOrders ?? [], [data]);

  const weekTotal = useMemo(() => sumBuckets(weekDays), [weekDays]);
  const monthTotal = useMemo(() => sumBuckets(monthWeeks), [monthWeeks]);
  const dayTotal = useMemo(
    () => weekDays.find((day) => day.date === todayKey) ?? emptyBucket(),
    [weekDays, todayKey],
  );

  const periodStart = period === 'day'
    ? todayKey
    : period === 'week'
      ? weekRange?.weekStart ?? ''
      : monthRange?.monthStart ?? '';
  const periodEnd = todayKey;
  const selectedTotal = period === 'day' ? dayTotal : period === 'week' ? weekTotal : monthTotal;

  const periodPenalties = useMemo(
    () => penalties.filter((penalty) =>
      inDateRange(istDateKey(penalty.at), periodStart, periodEnd)),
    [penalties, periodStart, periodEnd],
  );

  const recentActivity = useMemo(() => {
    const deliveries = recentOrders.map((order: ActivityOrder) => ({
      kind: 'delivery' as const,
      ...order,
    }));
    const penaltyItems = penalties.map((penalty: PenaltyItem) => ({
      kind: 'penalty' as const,
      ...penalty,
    }));

    return [...deliveries, ...penaltyItems]
      .filter((item) => inDateRange(istDateKey(item.at), periodStart, periodEnd))
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, 5);
  }, [recentOrders, penalties, periodStart, periodEnd]);

  const chartBars: ChartBar[] = useMemo(() => {
    if (period === 'month') {
      return monthWeeks.map((week) => ({
        key: week.startDate,
        label: week.label,
        total: grossIncome(week),
        deliveries: week.deliveries,
      }));
    }

    return weekDays.map((day, index) => ({
      key: day.date,
      label: DAY_LABELS[index] ?? day.date,
      total: grossIncome(day),
      deliveries: day.deliveries,
      highlight: period === 'day' && day.date === todayKey,
    }));
  }, [period, monthWeeks, weekDays, todayKey]);

  const settlement = data?.settlement ?? null;
  const settledAmount = settlement?.settledAmount ?? 0;
  const settledAtKey = settlement?.settledAt ? istDateKey(settlement.settledAt) : '';
  const payoutBalance = weekTotal.netTotal - settledAmount;
  const finalPayable = Math.max(0, payoutBalance);
  const payoutStatus: PayoutStatus = !settlement
    ? 'unsettled'
    : payoutBalance < -0.01
      ? 'owes'
      : payoutBalance > 0.01
        ? 'partial'
        : 'settled';

  const palette = theme === 'dark'
    ? {
        surface: 'bg-[#252525] border-[#363636]',
        subtle: 'bg-[#2C2C2C]',
        text: 'text-white',
        muted: 'text-[#9C9C9C]',
        divider: 'border-[#363636]',
        chip: 'bg-[#2C2C2C] text-[#9C9C9C]',
      }
    : {
        surface: 'bg-white border-[#E5E5E5]',
        subtle: 'bg-[#F3F4F6]',
        text: 'text-[#1C1C1C]',
        muted: 'text-[#696969]',
        divider: 'border-[#E5E5E5]',
        chip: 'bg-[#F3F4F6] text-[#696969]',
      };

  const toggleTheme = () => {
    setTheme((current) => {
      const next: Theme = current === 'dark' ? 'light' : 'dark';
      window.localStorage.setItem(THEME_KEY, next);
      return next;
    });
  };

  const retry = () => {
    activeControllerRef.current?.abort();
    activeControllerRef.current = null;
    inFlightRef.current = false;
    consecutiveFailuresRef.current = 0;
    nextPollAtRef.current = 0;
    setReloadKey((key) => key + 1);
  };
  const changePeriod = (next: Period) => {
    setPeriod(next);
    setPenaltyOpen(false);
  };

  return (
    <div data-theme={theme} data-testid="earnings-view" className={`space-y-5 ${palette.text}`}>
      <div className="flex items-center justify-between">
        <h1 className="font-heading text-2xl font-bold">Earnings</h1>
        <button
          type="button"
          data-testid="theme-toggle"
          aria-label="Toggle theme"
          aria-pressed={theme === 'light'}
          onClick={toggleTheme}
          className={`flex h-9 w-9 items-center justify-center rounded-xl border ${palette.surface} ${palette.muted}`}
        >
          {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
        </button>
      </div>

      <div
        role="tablist"
        aria-label="Earnings sections"
        className={`grid grid-cols-2 gap-1 rounded-xl border p-1 ${palette.surface}`}
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'overview'}
          data-testid="tab-overview"
          onClick={() => setTab('overview')}
          className={`rounded-lg py-2 text-xs font-bold ${tab === 'overview' ? 'bg-[#3AB757] text-white' : palette.muted}`}
        >
          Overview
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'payout'}
          data-testid="tab-payout"
          onClick={() => setTab('payout')}
          className={`rounded-lg py-2 text-xs font-bold ${tab === 'payout' ? 'bg-[#3AB757] text-white' : palette.muted}`}
        >
          Payout
        </button>
      </div>

      {error ? (
        <div data-testid="earnings-error" className={`rounded-2xl border p-5 ${palette.surface}`}>
          <div className={`flex items-center gap-3 ${palette.muted}`}>
            <AlertTriangle size={18} className="text-[#E23744]" />
            <p className="text-xs font-medium">{error}</p>
          </div>
          <button
            type="button"
            data-testid="earnings-retry"
            onClick={retry}
            className="mt-3 inline-flex items-center gap-2 rounded-lg bg-[#3AB757] px-3 py-2 text-xs font-bold text-white"
          >
            <RefreshCw size={14} /> Retry
          </button>
        </div>
      ) : loading ? (
        <div data-testid="earnings-loading" className="space-y-3">
          <div className={`h-24 animate-pulse rounded-2xl border ${palette.surface}`} />
          <div className={`h-48 animate-pulse rounded-2xl border ${palette.surface}`} />
        </div>
      ) : tab === 'overview' ? (
        <>
          <div
            role="group"
            aria-label="Earnings period"
            className={`grid grid-cols-3 gap-1 rounded-xl border p-1 ${palette.surface}`}
          >
            {(['day', 'week', 'month'] as Period[]).map((option) => (
              <button
                key={option}
                type="button"
                data-testid={`period-${option}`}
                aria-pressed={period === option}
                onClick={() => changePeriod(option)}
                className={`rounded-lg py-2 text-xs font-bold ${period === option ? 'bg-[#3AB757] text-white' : palette.muted}`}
              >
                {option === 'day' ? 'Day' : option === 'week' ? 'Week' : 'Month'}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div data-testid="kpi-total-income" className={`rounded-2xl border p-3 ${palette.surface}`}>
              <p className={`text-[10px] font-bold tracking-wide ${palette.muted}`}>TOTAL INCOME</p>
              <p className="mt-1 text-xl font-bold">{formatCurrency(grossIncome(selectedTotal))}</p>
              <p className={`mt-0.5 text-[10px] font-medium ${palette.muted}`}>all trips</p>
            </div>
            <div data-testid="kpi-orders" className={`rounded-2xl border p-3 ${palette.surface}`}>
              <p className={`text-[10px] font-bold tracking-wide ${palette.muted}`}>ORDERS</p>
              <p className="mt-1 text-xl font-bold">{selectedTotal.deliveries}</p>
              <p className={`mt-0.5 text-[10px] font-medium ${palette.muted}`}>delivered</p>
            </div>
            <div data-testid="kpi-order-amount" className={`rounded-2xl border p-3 ${palette.surface}`}>
              <p className={`text-[10px] font-bold tracking-wide ${palette.muted}`}>ORDER AMOUNT</p>
              <p className="mt-1 text-xl font-bold">{formatCurrency(selectedTotal.deliveredEarnings)}</p>
              <p className={`mt-0.5 text-[10px] font-medium ${palette.muted}`}>delivered</p>
            </div>
          </div>

          {selectedTotal.penaltyTotal > 0 && (
            <div className={`rounded-xl border-l-4 border-[#E23744] ${palette.surface}`}>
              <button
                type="button"
                data-testid="penalty-strip"
                aria-expanded={penaltyOpen}
                onClick={() => setPenaltyOpen((open) => !open)}
                className="flex w-full items-center justify-between gap-3 px-4 py-3"
              >
                <span className="flex items-center gap-2 text-xs font-bold text-[#E23744]">
                  <AlertTriangle size={15} />
                  {formatCurrency(selectedTotal.penaltyTotal)} penalties · {penaltyOpen ? 'tap to close' : 'tap to view'}
                </span>
                <ChevronDown
                  size={14}
                  className={`text-[#E23744] transition-transform ${penaltyOpen ? 'rotate-180' : ''}`}
                />
              </button>
              {penaltyOpen && (
                <div data-testid="penalty-list" className={`border-t px-4 py-2 ${palette.divider}`}>
                  {periodPenalties.map((penalty) => (
                    <div
                      key={penalty.id}
                      data-testid="penalty-row"
                      className="flex items-center justify-between gap-2 py-1.5 text-[11px]"
                    >
                      <span className="min-w-0 truncate">
                        Order {formatFriendlyId(penalty.reference, penalty.orderId)} · {penaltyLabel(penalty.reason)} · {formatDayMonth(istDateKey(penalty.at))}
                      </span>
                      <span className="shrink-0 font-bold text-[#E23744]">
                        {formatSignedCurrency(penalty.amount, '−')}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <WeeklyChart bars={chartBars} tone={theme} />

          <div data-testid="recent-activity" className={`rounded-2xl border p-4 ${palette.surface}`}>
            <h3 className={`mb-3 text-xs font-bold tracking-wide ${palette.muted}`}>Recent Activity</h3>
            {recentActivity.length === 0 ? (
              <p data-testid="activity-empty" className={`text-xs font-medium ${palette.muted}`}>
                No deliveries or penalties in this period
              </p>
            ) : (
              <div className="space-y-2.5">
                {recentActivity.map((item, index) => (
                  <div
                    key={`${item.kind}-${item.orderId}-${index}`}
                    data-testid={`activity-${item.kind}`}
                    className="flex items-center justify-between gap-2"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {item.kind === 'delivery'
                        ? <Bike size={14} className="shrink-0 text-[#3AB757]" />
                        : <AlertTriangle size={14} className="shrink-0 text-[#E23744]" />}
                      <div className="min-w-0">
                        <p className="truncate text-[11px] font-bold">
                          Order {formatFriendlyId(item.reference, item.orderId)}
                        </p>
                        <p className={`text-[10px] font-medium ${palette.muted}`}>
                          {formatRelativeTime(item.at)}
                          {item.kind === 'penalty'
                            ? ` · Penalty · ${penaltyLabel(item.reason)}`
                            : ' · Delivered'}
                        </p>
                      </div>
                    </div>
                    <span className={`shrink-0 text-xs font-bold ${item.kind === 'delivery' ? 'text-[#3AB757]' : 'text-[#E23744]'}`}>
                      {item.kind === 'delivery'
                        ? formatSignedCurrency(item.amount, '+')
                        : formatSignedCurrency(item.amount, '−')}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      ) : (
        <div data-testid="payout-card" className={`rounded-2xl border p-5 ${palette.surface}`}>
          <p className={`text-[10px] font-bold tracking-wide ${palette.muted}`}>
            CURRENT WEEK · {weekRange ? formatWeekRange(weekRange.weekStart, weekRange.weekEnd) : ''}
          </p>
          <p data-testid="final-payable" className="mt-3 text-4xl font-bold">
            {formatCurrency(finalPayable)}
          </p>
          <p className={`text-xs font-medium ${palette.muted}`}>Final payable</p>

          <div className={`mt-4 space-y-2 border-t pt-3 text-xs font-medium ${palette.divider}`}>
            <div className="flex justify-between">
              <span className={palette.muted}>Earned</span>
              <span>{formatCurrency(grossIncome(weekTotal))}</span>
            </div>
            <div className="flex justify-between">
              <span className={palette.muted}>Penalties</span>
              <span className={weekTotal.penaltyTotal > 0 ? 'text-[#E23744]' : ''}>
                {weekTotal.penaltyTotal > 0
                  ? formatSignedCurrency(weekTotal.penaltyTotal, '−')
                  : formatCurrency(0)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className={palette.muted}>Net</span>
              <span>{formatCurrency(weekTotal.netTotal)}</span>
            </div>
            <div className="flex justify-between">
              <span className={palette.muted}>Settled</span>
              <span>
                {settlement
                  ? `${formatCurrency(settledAmount)}${settledAtKey ? ` · ${formatDayMonth(settledAtKey)}` : ''}`
                  : 'Not settled'}
              </span>
            </div>
            {payoutStatus === 'owes' && (
              <div data-testid="payout-owes" className="flex justify-between text-[#E23744]">
                <span>Owe</span>
                <span>{formatCurrency(Math.abs(payoutBalance))}</span>
              </div>
            )}
            {payoutStatus === 'partial' && (
              <div data-testid="payout-partial" className="flex justify-between text-[#E2B93B]">
                <span>Remaining</span>
                <span>{formatCurrency(payoutBalance)}</span>
              </div>
            )}
          </div>

          {settlement?.notes && (
            <p className={`mt-3 text-[10px] italic ${palette.muted}`}>
              &ldquo;{settlement.notes}&rdquo;
            </p>
          )}

          <div
            data-testid="payout-status"
            className={`mt-4 rounded-lg px-3 py-2 text-[11px] font-bold ${palette.chip}`}
          >
            {payoutStatus === 'unsettled' && `Unsettled · next payout ${nextPayout}`}
            {payoutStatus === 'settled' && `Settled${settledAtKey ? ` · ${formatDayMonth(settledAtKey)}` : ''}`}
            {payoutStatus === 'partial' && `Partial · remaining ${formatCurrency(payoutBalance)}`}
            {payoutStatus === 'owes' && `Rider owes owner · ${formatCurrency(Math.abs(payoutBalance))}`}
          </div>
        </div>
      )}
    </div>
  );
}
