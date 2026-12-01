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

const mocks = vi.hoisted(() => ({ getRiderEarningHistory: vi.fn() }));

vi.mock('@/app/actions/riderActions', () => ({
  getRiderEarningHistory: mocks.getRiderEarningHistory,
}));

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
  mocks.getRiderEarningHistory.mockReset();
  mocks.getRiderEarningHistory.mockResolvedValue({ success: true, data: baseData });
});

afterEach(() => {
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
    expect(mocks.getRiderEarningHistory).toHaveBeenCalledWith('rider-1', 'token-1');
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
    expect(mocks.getRiderEarningHistory).toHaveBeenCalledTimes(1);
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
    mocks.getRiderEarningHistory.mockResolvedValue({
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
    });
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

  it('keeps the partial state and renders settlement notes', async () => {
    mocks.getRiderEarningHistory.mockResolvedValue({
      success: true,
      data: {
        ...baseData,
        settlement: { settledAmount: 20, settledAt: '2026-11-09T07:30:00.000Z', notes: 'cash' },
      },
    });
    await renderView();
    await act(async () => { fireEvent.click(screen.getByTestId('tab-payout')); });

    expect(screen.getByTestId('final-payable')).toHaveTextContent('₹44');
    expect(screen.getByTestId('payout-partial')).toHaveTextContent('₹44');
    expect(screen.getByTestId('payout-status')).toHaveTextContent('Partial · remaining ₹44');
    expect(screen.getByText(/cash/)).toBeInTheDocument();
  });

  it('keeps the owes state when settled exceeds net', async () => {
    mocks.getRiderEarningHistory.mockResolvedValue({
      success: true,
      data: {
        ...baseData,
        settlement: { settledAmount: 100, settledAt: '2026-11-09T07:30:00.000Z', notes: null },
      },
    });
    await renderView();
    await act(async () => { fireEvent.click(screen.getByTestId('tab-payout')); });

    expect(screen.getByTestId('final-payable')).toHaveTextContent('₹0');
    expect(screen.getByTestId('payout-owes')).toHaveTextContent('₹36');
    expect(screen.getByTestId('payout-status')).toHaveTextContent('Rider owes owner · ₹36');
    expect(screen.queryByTestId('payout-partial')).not.toBeInTheDocument();
  });

  it('shows the settled state with the settlement date', async () => {
    mocks.getRiderEarningHistory.mockResolvedValue({
      success: true,
      data: {
        ...baseData,
        settlement: { settledAmount: 64, settledAt: '2026-11-09T07:30:00.000Z', notes: null },
      },
    });
    await renderView();
    await act(async () => { fireEvent.click(screen.getByTestId('tab-payout')); });

    expect(screen.getByTestId('final-payable')).toHaveTextContent('₹0');
    expect(screen.getByTestId('payout-status')).toHaveTextContent('Settled · 9 Nov');
    expect(screen.queryByTestId('payout-owes')).not.toBeInTheDocument();
    expect(screen.queryByTestId('payout-partial')).not.toBeInTheDocument();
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
    mocks.getRiderEarningHistory.mockResolvedValueOnce({ success: false, error: 'Could not load earnings' });
    await renderView();

    expect(screen.getByTestId('earnings-error')).toHaveTextContent('Could not load earnings');
    expect(screen.queryByTestId('kpi-total-income')).not.toBeInTheDocument();

    mocks.getRiderEarningHistory.mockResolvedValueOnce({ success: true, data: baseData });
    await act(async () => { fireEvent.click(screen.getByTestId('earnings-retry')); });

    expect(screen.getByTestId('kpi-total-income')).toHaveTextContent('₹234');
    expect(mocks.getRiderEarningHistory).toHaveBeenCalledTimes(2);
  });

  it('shows a loading skeleton while fetching', async () => {
    let resolve!: (value: unknown) => void;
    mocks.getRiderEarningHistory.mockReturnValue(new Promise((res) => { resolve = res; }));
    await act(async () => { render(<EarningsView {...defaultProps} />); });

    expect(screen.getByTestId('earnings-loading')).toBeInTheDocument();

    await act(async () => {
      resolve({ success: true, data: baseData });
      await Promise.resolve();
    });
    expect(screen.getByTestId('kpi-total-income')).toBeInTheDocument();
  });

  it('refetches when riderId or sessionToken changes', async () => {
    const { rerender } = await renderView();

    await act(async () => {
      rerender(<EarningsView {...defaultProps} riderId="rider-2" />);
    });

    expect(mocks.getRiderEarningHistory).toHaveBeenLastCalledWith('rider-2', 'token-1');
    expect(mocks.getRiderEarningHistory).toHaveBeenCalledTimes(2);
  });

  it('does not render the legacy today props', async () => {
    await renderView();

    expect(screen.queryByText("Today's Earnings")).not.toBeInTheDocument();
    expect(screen.queryByText('₹500')).not.toBeInTheDocument();
  });
});
