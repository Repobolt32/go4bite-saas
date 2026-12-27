import { render, screen, fireEvent, act, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import EarningsView from './EarningsView';
import type { RiderEarningsSummary } from '@/app/actions/riderActions';

vi.mock('./WeeklyChart', () => ({
  default: ({ bars, tone }: {
    bars: Array<{ label: string; total: number; highlight?: boolean }>;
    tone?: string;
  }) => (
    <div data-testid="weekly-chart" data-bars={String(bars.length)} data-tone={tone ?? 'dark'}>
      {bars.map((bar) => `${bar.label}:${bar.total}${bar.highlight ? ':today' : ''}`).join('|')}
    </div>
  ),
}));

const fetchMock = vi.fn();

function makeFetchResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function makeAbortablePendingFetch(onSignal?: (signal: AbortSignal) => void) {
  return (_url: unknown, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (signal) {
        onSignal?.(signal);
        if (signal.aborted) {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
          return;
        }
        signal.addEventListener(
          'abort',
          () => reject(new DOMException('The operation was aborted.', 'AbortError')),
          { once: true },
        );
      }
    });
}

vi.mock('@/lib/payout', () => ({
  getPayoutWeekday: () => 4,
  getNextPayoutDate: () => '2026-11-12',
  formatPayoutDate: () => 'Thursday, 12 Nov',
}));

const zero = {
  deliveredEarnings: 0,
  cancelledEarnings: 0,
  otherEarnings: 0,
  penaltyTotal: 0,
  netTotal: 0,
  deliveries: 0,
};

const baseData: RiderEarningsSummary = {
  weekDays: [
    { date: '2026-11-09', deliveredEarnings: 105, cancelledEarnings: 0, otherEarnings: 25, penaltyTotal: 100, netTotal: 30, deliveries: 2 },
    { date: '2026-11-10', deliveredEarnings: 0, cancelledEarnings: 60, otherEarnings: 24, penaltyTotal: 50, netTotal: 34, deliveries: 0 },
    { date: '2026-11-11', ...zero },
    { date: '2026-11-12', ...zero },
    { date: '2026-11-13', ...zero },
    { date: '2026-11-14', ...zero },
    { date: '2026-11-15', ...zero },
  ],
  monthWeeks: [
    { startDate: '2026-11-01', endDate: '2026-11-01', label: 'W1', ...zero },
    { startDate: '2026-11-02', endDate: '2026-11-08', label: 'W2', deliveredEarnings: 20, cancelledEarnings: 0, otherEarnings: 0, penaltyTotal: 25, netTotal: -5, deliveries: 1 },
    { startDate: '2026-11-09', endDate: '2026-11-15', label: 'W3', deliveredEarnings: 105, cancelledEarnings: 60, otherEarnings: 49, penaltyTotal: 150, netTotal: 64, deliveries: 2 },
    { startDate: '2026-11-16', endDate: '2026-11-22', label: 'W4', ...zero },
    { startDate: '2026-11-23', endDate: '2026-11-29', label: 'W5', ...zero },
    { startDate: '2026-11-30', endDate: '2026-11-30', label: 'W6', ...zero },
  ],
  penalties: [
    { id: 'p1', orderId: 'order-r1', reference: 'R1', at: '2026-11-09T05:30:00.000Z', amount: 100, reason: 'Late handback' },
    { id: 'p2', orderId: 'order-r2', reference: 'R2', at: '2026-11-09T02:30:00.000Z', amount: 50, reason: '410' },
    { id: 'p3', orderId: 'order-r3', reference: 'R3', at: '2026-11-08T07:30:00.000Z', amount: 25, reason: 'Handback never completed' },
  ],
  recentOrders: [
    { orderId: 'order-d1', reference: 'D1', at: '2026-11-09T04:30:00.000Z', amount: 45 },
    { orderId: 'order-d2', reference: 'D2', at: '2026-11-09T03:30:00.000Z', amount: 60 },
    { orderId: 'order-d3', reference: 'D3', at: '2026-11-08T06:30:00.000Z', amount: 20 },
    { orderId: 'order-d4', reference: 'D4', at: '2026-11-07T06:30:00.000Z', amount: 25 },
    { orderId: 'order-d5', reference: 'D5', at: '2026-11-06T06:30:00.000Z', amount: 30 },
  ],
  settlement: null,
};

const defaultProps = {
  riderId: 'rider-1',
  sessionToken: 'token-1',
  todayEarnings: 500,
  todayDeliveries: 3,
  todayDistanceKm: 10,
};

async function renderView(overrides: Partial<ComponentProps<typeof EarningsView>> = {}) {
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(<EarningsView {...defaultProps} {...overrides} />);
  });
  return result;
}

beforeEach(() => {
  vi.setSystemTime(new Date('2026-11-09T12:00:00+05:30'));
  window.localStorage.clear();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(makeFetchResponse({ success: true, data: baseData }));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('EarningsView', () => {
  it('defaults to Month and renders month-to-date KPIs', async () => {
    await renderView();

    expect(screen.getByTestId('earnings-view')).toHaveAttribute('data-theme', 'dark');
    expect(within(screen.getByTestId('kpi-total-income')).getByText('₹234')).toBeInTheDocument();
    expect(within(screen.getByTestId('kpi-orders')).getByText('3')).toBeInTheDocument();
    expect(within(screen.getByTestId('kpi-order-amount')).getByText('₹125')).toBeInTheDocument();
    expect(screen.getByTestId('weekly-chart')).toHaveAttribute('data-bars', '6');
    expect(screen.getByTestId('weekly-chart').textContent).toContain('W3:214');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/rider/earnings?riderId=rider-1',
      expect.objectContaining({
        headers: { Authorization: 'Bearer token-1' },
        cache: 'no-store',
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it('switches to Week without refetching', async () => {
    await renderView();
    await act(async () => { fireEvent.click(screen.getByTestId('period-week')); });

    expect(within(screen.getByTestId('kpi-total-income')).getByText('₹214')).toBeInTheDocument();
    expect(within(screen.getByTestId('kpi-orders')).getByText('2')).toBeInTheDocument();
    expect(within(screen.getByTestId('kpi-order-amount')).getByText('₹105')).toBeInTheDocument();
    expect(screen.getByTestId('weekly-chart')).toHaveAttribute('data-bars', '7');
    expect(screen.getByTestId('weekly-chart').textContent).toContain('Mon:130');
    expect(screen.getByTestId('weekly-chart').textContent).toContain('Tue:84');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('switches to Day and highlights today only', async () => {
    await renderView();
    await act(async () => { fireEvent.click(screen.getByTestId('period-day')); });

    expect(within(screen.getByTestId('kpi-total-income')).getByText('₹130')).toBeInTheDocument();
    expect(within(screen.getByTestId('kpi-orders')).getByText('2')).toBeInTheDocument();
    expect(within(screen.getByTestId('kpi-order-amount')).getByText('₹105')).toBeInTheDocument();
    expect(screen.getByTestId('weekly-chart').textContent).toContain('Mon:130:today');
    expect(screen.getByTestId('weekly-chart').textContent).toContain('Tue:84');
    expect(screen.getByTestId('weekly-chart').textContent).not.toContain('Wed:0:today');
  });

  it('expands and collapses the penalty strip', async () => {
    await renderView();
    await act(async () => { fireEvent.click(screen.getByTestId('penalty-strip')); });

    const list = screen.getByTestId('penalty-list');
    expect(within(list).getByText(/Order #R1/)).toHaveTextContent('Late handback');
    expect(within(list).getByText(/Order #R2/)).toHaveTextContent('Food return penalty');
    expect(within(list).getByText(/Order #R3/)).toHaveTextContent('Handback never completed');
    expect(within(list).getByText('−₹100')).toBeInTheDocument();

    await act(async () => { fireEvent.click(screen.getByTestId('penalty-strip')); });
    expect(screen.queryByTestId('penalty-list')).not.toBeInTheDocument();
  });

  it('shows the five newest activity items for Month', async () => {
    await renderView();

    const activity = screen.getByTestId('recent-activity');
    const rows = within(activity).getAllByTestId(/^activity-/);
    expect(rows).toHaveLength(5);
    expect(rows[0]).toHaveTextContent('#R1');
    expect(rows[1]).toHaveTextContent('#D1');
    expect(rows[4]).toHaveTextContent('#R3');
    expect(rows[4]).toHaveTextContent('Penalty');
  });

  it('shows the empty activity state and hides a zero penalty strip', async () => {
    fetchMock.mockResolvedValueOnce(makeFetchResponse({
      success: true,
      data: {
        weekDays: baseData.weekDays.map((day) => ({ date: day.date, ...zero })),
        monthWeeks: baseData.monthWeeks.map((week) => ({
          startDate: week.startDate,
          endDate: week.endDate,
          label: week.label,
          ...zero,
        })),
        penalties: [],
        recentOrders: [],
        settlement: null,
      },
    }));
    await renderView();

    expect(screen.getByTestId('activity-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('penalty-strip')).not.toBeInTheDocument();
  });

  it('shows the payout tab and hides overview sections', async () => {
    await renderView();
    await act(async () => { fireEvent.click(screen.getByTestId('tab-payout')); });

    expect(screen.getByTestId('tab-payout')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('tab-overview')).toHaveAttribute('aria-selected', 'false');
    expect(screen.queryByTestId('period-month')).not.toBeInTheDocument();
    expect(screen.queryByTestId('weekly-chart')).not.toBeInTheDocument();
    expect(screen.queryByTestId('recent-activity')).not.toBeInTheDocument();

    const card = screen.getByTestId('payout-card');
    expect(within(card).getByTestId('final-payable')).toHaveTextContent('₹64');
    expect(within(card).getByText('Earned')).toBeInTheDocument();
    expect(within(card).getByText('₹214')).toBeInTheDocument();
    expect(within(card).getByText('−₹150')).toBeInTheDocument();
    expect(within(card).getByTestId('payout-status')).toHaveTextContent('Unsettled · next payout Thursday, 12 Nov');
  });

  it('keeps the owes state when settled exceeds net', async () => {
    fetchMock.mockResolvedValueOnce(makeFetchResponse({
      success: true,
      data: {
        ...baseData,
        settlement: {
          settledAmount: 100,
          settledAt: '2026-11-09T07:30:00.000Z',
          notes: null,
        },
      },
    }));
    await renderView();
    await act(async () => { fireEvent.click(screen.getByTestId('tab-payout')); });

    expect(screen.getByTestId('final-payable')).toHaveTextContent('₹0');
    expect(screen.getByTestId('payout-owes')).toHaveTextContent('₹36');
    expect(screen.getByTestId('payout-status')).toHaveTextContent('Rider owes owner · ₹36');
    expect(screen.queryByTestId('payout-partial')).not.toBeInTheDocument();
  });

  it('keeps the partial state and renders settlement notes', async () => {
    fetchMock.mockResolvedValueOnce(makeFetchResponse({
      success: true,
      data: {
        ...baseData,
        settlement: { settledAmount: 20, settledAt: '2026-11-09T07:30:00.000Z', notes: 'cash' },
      },
    }));
    await renderView();
    await act(async () => { fireEvent.click(screen.getByTestId('tab-payout')); });

    expect(screen.getByTestId('final-payable')).toHaveTextContent('₹44');
    expect(screen.getByTestId('payout-partial')).toHaveTextContent('₹44');
    expect(screen.getByTestId('payout-status')).toHaveTextContent('Partial · remaining ₹44');
    expect(screen.getByText(/cash/)).toBeInTheDocument();
  });

  it('shows the settled state with the settlement date', async () => {
    fetchMock.mockResolvedValueOnce(makeFetchResponse({
      success: true,
      data: {
        ...baseData,
        settlement: {
          settledAmount: 64,
          settledAt: '2026-11-09T07:30:00.000Z',
          notes: null,
        },
      },
    }));
    await renderView();
    await act(async () => { fireEvent.click(screen.getByTestId('tab-payout')); });

    expect(screen.getByTestId('final-payable')).toHaveTextContent('₹0');
    expect(screen.getByTestId('payout-status')).toHaveTextContent('Settled · 9 Nov');
    expect(screen.queryByTestId('payout-owes')).not.toBeInTheDocument();
    expect(screen.queryByTestId('payout-partial')).not.toBeInTheDocument();
  });

  it('picks up a new settlement when the app becomes visible again', async () => {
    await renderView();
    await act(async () => { fireEvent.click(screen.getByTestId('tab-payout')); });
    expect(screen.getByTestId('payout-status')).toHaveTextContent('Unsettled');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValueOnce(makeFetchResponse({
      success: true,
      data: {
        ...baseData,
        settlement: {
          settledAmount: 64,
          settledAt: '2026-11-09T07:30:00.000Z',
          notes: null,
        },
      },
    }));
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/rider/earnings?riderId=rider-1',
      expect.objectContaining({
        headers: { Authorization: 'Bearer token-1' },
        cache: 'no-store',
        signal: expect.any(AbortSignal),
      }),
    );
    expect(screen.getByTestId('payout-status')).toHaveTextContent('Settled · 9 Nov');
  });

  it('polls for a new settlement while the view stays open', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-09T12:00:00+05:30'));
    await renderView();
    await act(async () => { fireEvent.click(screen.getByTestId('tab-payout')); });
    expect(screen.getByTestId('payout-status')).toHaveTextContent('Unsettled');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValueOnce(makeFetchResponse({
      success: true,
      data: {
        ...baseData,
        settlement: {
          settledAmount: 64,
          settledAt: '2026-11-09T07:30:00.000Z',
          notes: null,
        },
      },
    }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/rider/earnings?riderId=rider-1',
      expect.objectContaining({
        headers: { Authorization: 'Bearer token-1' },
        cache: 'no-store',
        signal: expect.any(AbortSignal),
      }),
    );
    expect(screen.getByTestId('payout-status')).toHaveTextContent('Settled · 9 Nov');
  });

  it('persists the theme locally and only on the Earnings root', async () => {
    const { unmount } = await renderView();
    expect(screen.getByTestId('earnings-view')).toHaveAttribute('data-theme', 'dark');
    expect(screen.getByTestId('weekly-chart')).toHaveAttribute('data-tone', 'dark');
    expect(document.documentElement).not.toHaveAttribute('data-theme');

    await act(async () => { fireEvent.click(screen.getByTestId('theme-toggle')); });
    expect(screen.getByTestId('earnings-view')).toHaveAttribute('data-theme', 'light');
    expect(screen.getByTestId('weekly-chart')).toHaveAttribute('data-tone', 'light');
    expect(window.localStorage.getItem('rider-earnings-theme')).toBe('light');

    unmount();
    await act(async () => { render(<EarningsView {...defaultProps} />); });
    expect(screen.getByTestId('earnings-view')).toHaveAttribute('data-theme', 'light');
  });

  it('shows a generic error, clears data, and retries', async () => {
    fetchMock.mockResolvedValueOnce(
      makeFetchResponse({ success: false, error: 'Could not load earnings' }, 503),
    );
    await renderView();

    expect(screen.getByTestId('earnings-error')).toHaveTextContent('Could not load earnings');
    expect(screen.queryByTestId('kpi-total-income')).not.toBeInTheDocument();

    fetchMock.mockResolvedValueOnce(makeFetchResponse({ success: true, data: baseData }));
    await act(async () => { fireEvent.click(screen.getByTestId('earnings-retry')); });

    expect(screen.getByTestId('kpi-total-income')).toHaveTextContent('₹234');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('shows a loading skeleton while fetching', async () => {
    let resolve!: (value: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>((res) => { resolve = res; }));
    await act(async () => { render(<EarningsView {...defaultProps} />); });

    expect(screen.getByTestId('earnings-loading')).toBeInTheDocument();

    await act(async () => {
      resolve(makeFetchResponse({ success: true, data: baseData }));
      await Promise.resolve();
    });
    expect(screen.getByTestId('kpi-total-income')).toBeInTheDocument();
  });

  it('refetches when riderId or sessionToken changes', async () => {
    const { rerender } = await renderView();

    await act(async () => {
      rerender(<EarningsView {...defaultProps} riderId="rider-2" />);
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/rider/earnings?riderId=rider-2',
      expect.objectContaining({
        headers: { Authorization: 'Bearer token-1' },
        cache: 'no-store',
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it('times out a hung initial fetch, aborts AbortSignal, clears loading, and recovers on Retry', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-09T12:00:00+05:30'));
    const observedSignals: AbortSignal[] = [];
    fetchMock
      .mockImplementationOnce(makeAbortablePendingFetch((signal) => observedSignals.push(signal)))
      .mockImplementationOnce((_url, init) => {
        if (init?.signal) observedSignals.push(init.signal);
        return Promise.resolve(makeFetchResponse({ success: true, data: baseData }));
      });

    await renderView();
    expect(screen.getByTestId('earnings-loading')).toBeInTheDocument();
    expect(observedSignals[0]?.aborted).toBe(false);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(observedSignals[0]?.aborted).toBe(true);
    expect(screen.queryByTestId('earnings-loading')).not.toBeInTheDocument();
    expect(screen.getByTestId('earnings-error')).toHaveTextContent(
      'Earnings request timed out. Tap Retry to try again.',
    );
    expect(screen.getByTestId('earnings-retry')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId('earnings-retry'));
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(observedSignals[1]?.aborted).toBe(false);
    expect(screen.queryByTestId('earnings-error')).not.toBeInTheDocument();
    expect(screen.getByTestId('kpi-total-income')).toHaveTextContent('₹234');
  });

  it('aborts in-flight initial fetch on unmount', async () => {
    let observedSignal: AbortSignal | undefined;
    fetchMock.mockImplementationOnce(
      makeAbortablePendingFetch((signal) => {
        observedSignal = signal;
      }),
    );

    const { unmount } = await renderView();
    expect(screen.getByTestId('earnings-loading')).toBeInTheDocument();
    expect(observedSignal?.aborted).toBe(false);

    unmount();
    expect(observedSignal?.aborted).toBe(true);
  });

  it('aborts superseded initial fetch on prop change so stale responses cannot overwrite state', async () => {
    let observedSignal: AbortSignal | undefined;
    let resolveFirst!: (value: Response) => void;
    fetchMock
      .mockImplementationOnce((_url, init) => {
        observedSignal = init?.signal;
        return new Promise<Response>((resolve) => {
          resolveFirst = resolve;
        });
      })
      .mockResolvedValueOnce(
        makeFetchResponse({
          success: true,
          data: {
            ...baseData,
            monthWeeks: [
              { startDate: '2026-11-09', endDate: '2026-11-15', label: 'W1', ...zero, deliveredEarnings: 999, netTotal: 999, deliveries: 9 },
            ],
          },
        }),
      );

    const { rerender } = await renderView();
    expect(observedSignal?.aborted).toBe(false);

    await act(async () => {
      rerender(<EarningsView {...defaultProps} riderId="rider-2" />);
    });

    expect(observedSignal?.aborted).toBe(true);
    expect(within(screen.getByTestId('kpi-total-income')).getByText('₹999')).toBeInTheDocument();

    // Late resolution of the superseded request must not overwrite rider-2's data.
    await act(async () => {
      resolveFirst(makeFetchResponse({ success: true, data: baseData }));
      await Promise.resolve();
    });
    expect(within(screen.getByTestId('kpi-total-income')).getByText('₹999')).toBeInTheDocument();
  });

  it('fails closed with error instead of infinite loading when sessionToken or riderId is missing', async () => {
    await renderView({ sessionToken: undefined });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByTestId('earnings-loading')).not.toBeInTheDocument();
    expect(screen.getByTestId('earnings-error')).toHaveTextContent('Could not load earnings');
    expect(screen.getByTestId('earnings-retry')).toBeInTheDocument();
  });

  it('shows fallback error on network failure and recovers on Retry', async () => {
    fetchMock.mockRejectedValueOnce(new Error('network down'));
    await renderView();

    expect(screen.queryByTestId('earnings-loading')).not.toBeInTheDocument();
    expect(screen.getByTestId('earnings-error')).toHaveTextContent('Could not load earnings');
    expect(screen.getByTestId('earnings-retry')).toBeInTheDocument();

    fetchMock.mockResolvedValueOnce(makeFetchResponse({ success: true, data: baseData }));
    await act(async () => { fireEvent.click(screen.getByTestId('earnings-retry')); });

    expect(screen.queryByTestId('earnings-error')).not.toBeInTheDocument();
    expect(screen.getByTestId('kpi-total-income')).toHaveTextContent('₹234');
  });

  it('does not render the legacy today props', async () => {
    await renderView();

    expect(screen.queryByText("Today's Earnings")).not.toBeInTheDocument();
    expect(screen.queryByText('₹500')).not.toBeInTheDocument();
  });

  it('enforces single-flight so visibilitychange does not overlap an in-flight initial load or 60s poll', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-09T12:00:00+05:30'));

    let resolveInitial!: (value: Response) => void;
    let resolvePoll!: (value: Response) => void;
    fetchMock
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveInitial = resolve; }))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolvePoll = resolve; }))
      .mockResolvedValue(makeFetchResponse({ success: true, data: baseData }));

    await renderView();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // visibilitychange while initial load is still in-flight must NOT start a second fetch.
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Resolve initial load -> single-flight guard clears.
    await act(async () => {
      resolveInitial(makeFetchResponse({ success: true, data: baseData }));
      await Promise.resolve();
    });
    expect(screen.getByTestId('kpi-total-income')).toHaveTextContent('₹234');

    // t=60s: first poll starts and stays in-flight.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Overlapping visibilitychange while 60s poll is in-flight must NOT start a third fetch.
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Resolve poll #1 -> next 60s tick runs normally.
    await act(async () => {
      resolvePoll(makeFetchResponse({ success: true, data: baseData }));
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('aborts a timed-out background poll after 10s, preserves rendered data, and backs off', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-09T12:00:00+05:30'));
    let observedPollSignal: AbortSignal | undefined;
    fetchMock
      .mockResolvedValueOnce(makeFetchResponse({ success: true, data: baseData }))
      .mockImplementationOnce(
        makeAbortablePendingFetch((signal) => {
          observedPollSignal = signal;
        }),
      )
      .mockResolvedValue(makeFetchResponse({ success: true, data: baseData }));

    await renderView();
    expect(screen.getByTestId('kpi-total-income')).toHaveTextContent('₹234');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // t=60s: background poll starts and hangs.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(observedPollSignal?.aborted).toBe(false);

    // t=70s (10s timeout): signal aborted, existing data kept, 120s backoff starts (until t=190s).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9_999);
    });
    expect(observedPollSignal?.aborted).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(observedPollSignal?.aborted).toBe(true);
    expect(screen.getByTestId('kpi-total-income')).toHaveTextContent('₹234');
    expect(screen.queryByTestId('earnings-loading')).not.toBeInTheDocument();
    expect(screen.queryByTestId('earnings-error')).not.toBeInTheDocument();

    // t=120s and t=180s: ticks skipped while backed off until t=190s.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(110_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // t=240s: next tick runs after backoff expires and succeeds, restoring 60s cadence.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('backs off background poll failures (120s -> 240s -> 300s cap), keeps data, and resets on success', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-09T12:00:00+05:30'));
    fetchMock
      .mockResolvedValueOnce(makeFetchResponse({ success: true, data: baseData }))
      .mockResolvedValueOnce(makeFetchResponse({ success: false, error: 'Server error' }, 500))
      .mockResolvedValueOnce(makeFetchResponse({ success: false, error: 'Unavailable' }, 503))
      .mockResolvedValueOnce(makeFetchResponse({ success: false, error: 'Query failed' }, 200))
      .mockResolvedValue(makeFetchResponse({ success: true, data: baseData }));

    await renderView();
    expect(screen.getByTestId('kpi-total-income')).toHaveTextContent('₹234');

    // t=60s: failure #1 (HTTP 500) -> 120s backoff (next eligible t=180s).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('kpi-total-income')).toHaveTextContent('₹234');
    expect(screen.queryByTestId('earnings-error')).not.toBeInTheDocument();

    // t=120s: skipped during 120s backoff.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // t=180s: failure #2 (HTTP 503) -> 240s backoff (next eligible t=420s).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId('kpi-total-income')).toHaveTextContent('₹234');

    // t=240s, 300s, 360s: skipped during 240s backoff.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(180_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // t=420s: failure #3 ({ success: false }) -> capped at 300s backoff (next eligible t=720s).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(screen.getByTestId('kpi-total-income')).toHaveTextContent('₹234');

    // t=480s, 540s, 600s, 660s: skipped during 300s capped backoff.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(240_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);

    // t=720s: poll #4 succeeds -> resets backoff.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(5);

    // t=780s: healthy 60s cadence restored.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it('skips scheduled poll ticks while in initial error state without data', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-09T12:00:00+05:30'));
    fetchMock.mockResolvedValueOnce(
      makeFetchResponse({ success: false, error: 'Could not load earnings' }, 503),
    );

    await renderView();
    expect(screen.getByTestId('earnings-error')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(180_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('visibilitychange recovery refresh during backoff updates data and resets to 60s cadence', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-09T12:00:00+05:30'));
    fetchMock
      .mockResolvedValueOnce(makeFetchResponse({ success: true, data: baseData }))
      .mockResolvedValueOnce(makeFetchResponse({ success: false, error: 'Unavailable' }, 503))
      .mockResolvedValueOnce(makeFetchResponse({
        success: true,
        data: {
          ...baseData,
          settlement: {
            settledAmount: 64,
            settledAt: '2026-11-09T07:30:00.000Z',
            notes: null,
          },
        },
      }))
      .mockResolvedValue(makeFetchResponse({ success: true, data: baseData }));

    await renderView();
    await act(async () => { fireEvent.click(screen.getByTestId('tab-payout')); });
    expect(screen.getByTestId('payout-status')).toHaveTextContent('Unsettled');

    // t=60s: poll fails with 503 -> enters 120s backoff (next scheduled tick t=120s would be skipped).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Visibility recovery bypasses backoff immediately when not in-flight and succeeds.
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId('payout-status')).toHaveTextContent('Settled · 9 Nov');

    // t=120s: healthy 60s cadence was restored by recovery success.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('explicit Retry resets backoff and restores healthy 60s polling cadence', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-09T12:00:00+05:30'));
    fetchMock
      .mockResolvedValueOnce(makeFetchResponse({ success: false, error: 'Could not load earnings' }, 503))
      .mockResolvedValueOnce(makeFetchResponse({ success: false, error: 'Still down' }, 503))
      .mockResolvedValue(makeFetchResponse({ success: true, data: baseData }));

    await renderView();
    expect(screen.getByTestId('earnings-error')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Visibility recovery fails while in initial error state -> sets 120s backoff.
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('earnings-error')).toBeInTheDocument();

    // Explicit Retry resets backoff and succeeds.
    await act(async () => {
      fireEvent.click(screen.getByTestId('earnings-retry'));
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId('kpi-total-income')).toHaveTextContent('₹234');

    // Next 60s poll runs normally without waiting out the prior 120s backoff.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('skips scheduled poll ticks and visibilitychange while document.hidden or visibilityState is hidden', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-09T12:00:00+05:30'));
    await renderView();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const hiddenSpy = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000);
      });
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await Promise.resolve();
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      hiddenSpy.mockRestore();
    }

    const visibilitySpy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000);
      });
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await Promise.resolve();
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      // Restoring visibility to 'visible' allows visibilitychange recovery refresh.
      visibilitySpy.mockReturnValue('visible');
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await Promise.resolve();
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      visibilitySpy.mockRestore();
    }
  });

  it('aborts an in-flight background poll on unmount', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-09T12:00:00+05:30'));
    let observedPollSignal: AbortSignal | undefined;
    fetchMock
      .mockResolvedValueOnce(makeFetchResponse({ success: true, data: baseData }))
      .mockImplementationOnce(
        makeAbortablePendingFetch((signal) => {
          observedPollSignal = signal;
        }),
      );

    const { unmount } = await renderView();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(observedPollSignal?.aborted).toBe(false);

    unmount();
    expect(observedPollSignal?.aborted).toBe(true);
  });

  it('aborts an in-flight background poll when riderId changes', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-09T12:00:00+05:30'));
    let observedPollSignal: AbortSignal | undefined;
    fetchMock
      .mockResolvedValueOnce(makeFetchResponse({ success: true, data: baseData }))
      .mockImplementationOnce(
        makeAbortablePendingFetch((signal) => {
          observedPollSignal = signal;
        }),
      )
      .mockResolvedValueOnce(makeFetchResponse({ success: true, data: baseData }));

    const { rerender } = await renderView();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(observedPollSignal?.aborted).toBe(false);

    await act(async () => {
      rerender(<EarningsView {...defaultProps} riderId="rider-2" />);
    });
    expect(observedPollSignal?.aborted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('times out and aborts if Earnings response.json() hangs after headers arrive', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-09T12:00:00+05:30'));
    let observedSignal: AbortSignal | undefined;
    fetchMock.mockImplementationOnce((_url, init) => {
      observedSignal = init?.signal;
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => new Promise(() => {}),
      } as unknown as Response);
    });

    await renderView();
    expect(screen.getByTestId('earnings-loading')).toBeInTheDocument();
    expect(observedSignal?.aborted).toBe(false);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(observedSignal?.aborted).toBe(true);
    expect(screen.queryByTestId('earnings-loading')).not.toBeInTheDocument();
    expect(screen.getByTestId('earnings-error')).toHaveTextContent(
      'Earnings request timed out. Tap Retry to try again.',
    );
  });

  it('preserves existing rendered data when sessionToken refreshes for the same rider', async () => {
    let resolveRefresh!: (value: Response) => void;
    fetchMock
      .mockResolvedValueOnce(makeFetchResponse({ success: true, data: baseData }))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveRefresh = resolve; }));

    const { rerender } = await renderView();
    expect(within(screen.getByTestId('kpi-total-income')).getByText('₹234')).toBeInTheDocument();

    await act(async () => {
      rerender(<EarningsView {...defaultProps} sessionToken="token-2" />);
    });

    expect(screen.queryByTestId('earnings-loading')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('kpi-total-income')).getByText('₹234')).toBeInTheDocument();

    await act(async () => {
      resolveRefresh(makeFetchResponse({ success: true, data: baseData }));
      await Promise.resolve();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('shows total earnings only with no component breakdown labels', async () => {
    fetchMock.mockResolvedValueOnce(makeFetchResponse({ success: true, data: baseData }));

    await renderView();

    expect(within(screen.getByTestId('kpi-total-income')).getByText('₹234')).toBeInTheDocument();
    expect(screen.queryByText(/Base pay|Return pay|Peak pay/i)).not.toBeInTheDocument();
  });
});
