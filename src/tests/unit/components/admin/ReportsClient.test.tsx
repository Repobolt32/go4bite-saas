import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ReportsClient from '@/components/admin/ReportsClient';
import AdminReportsPage from '@/app/admin/reports/page';
import * as reportActions from '@/app/actions/reportActions';

const navMocks = vi.hoisted(() => ({
  push: vi.fn(),
  pathname: '/admin/reports',
  searchParams: new URLSearchParams(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: navMocks.push }),
  usePathname: () => navMocks.pathname,
  useSearchParams: () => navMocks.searchParams,
}));

vi.mock('@/app/actions/reportActions', () => ({
  getDailyReport: vi.fn(),
}));

const multiDayReport: reportActions.DailyReport = {
  range: {
    start: '2026-12-10',
    end: '2026-12-12',
  },
  totals: {
    totalOrders: 15,
    totalRevenue: 4200,
    ordersByStatus: {
      delivered: 11,
      confirmed: 2,
      cancelled: 2,
    },
  },
  days: [
    {
      date: '2026-12-10',
      orderCount: 5,
      revenue: 1500,
      riderPayout: 200,
      netMargin: 1350,
    },
    {
      date: '2026-12-11',
      orderCount: 0,
      revenue: 0,
      riderPayout: 0,
      netMargin: 0,
    },
    {
      date: '2026-12-12',
      orderCount: 10,
      revenue: 2700,
      riderPayout: 400,
      netMargin: 2450,
    },
  ],
};

const singleDayReport: reportActions.DailyReport = {
  range: {
    start: '2026-11-06',
    end: '2026-11-06',
  },
  totals: {
    totalOrders: 42,
    totalRevenue: 8500,
    ordersByStatus: {
      delivered: 38,
      cancelled: 4,
    },
  },
  days: [
    {
      date: '2026-11-06',
      orderCount: 42,
      revenue: 8500,
      riderPayout: 1200,
      netMargin: 7300,
    },
  ],
};

function selectRange(start: string, end: string) {
  fireEvent.change(screen.getByTestId('report-range-start'), { target: { value: start } });
  fireEvent.change(screen.getByTestId('report-range-end'), { target: { value: end } });
  fireEvent.click(screen.getByRole('button', { name: /^apply$/i }));
}

describe('ReportsClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    navMocks.push.mockReset();
    navMocks.pathname = '/admin/reports';
    navMocks.searchParams = new URLSearchParams();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('renders range-framed cards, status summary, and daily table immediately without calling getDailyReport when initialData is provided', () => {
    render(<ReportsClient initialData={multiDayReport} />);

    expect(reportActions.getDailyReport).toHaveBeenCalledTimes(0);

    expect(screen.queryByText(/Last 7 Days/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Total today/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Today \(excl\. cancelled\)/i)).not.toBeInTheDocument();

    expect(screen.getByText(/Orders by Status — 10 Dec 2026 – 12 Dec 2026/)).toBeInTheDocument();
    expect(screen.getByText(/Daily Breakdown — 10 Dec 2026 – 12 Dec 2026/)).toBeInTheDocument();

    expect(screen.getByText('₹4,200')).toBeInTheDocument();
    expect(screen.getByText('15')).toBeInTheDocument();
    expect(screen.getByText('11')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();

    expect(screen.getByText('delivered: 11')).toBeInTheDocument();
    expect(screen.getByText('confirmed: 2')).toBeInTheDocument();
    expect(screen.getByText('cancelled: 2')).toBeInTheDocument();

    const table = screen.getByRole('table');
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(4);
    expect(within(table).getByText('Thu, 10 Dec')).toBeInTheDocument();
    expect(within(table).getByText('Fri, 11 Dec')).toBeInTheDocument();
    expect(within(table).getByText('Sat, 12 Dec')).toBeInTheDocument();
    expect(within(table).getByText('₹1,500')).toBeInTheDocument();
    expect(within(table).getByText('₹2,700')).toBeInTheDocument();
  });

  it('renders single-day range with a single-date heading and one table row', () => {
    render(<ReportsClient initialData={singleDayReport} />);

    expect(screen.getByText(/Daily Breakdown — 6 Nov 2026/)).toBeInTheDocument();
    expect(screen.getByText('Fri, 6 Nov')).toBeInTheDocument();
    expect(screen.getAllByText('42').length).toBeGreaterThanOrEqual(1);
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(2);
  });

  it('calls getDailyReport exactly once when initialData is not provided', async () => {
    vi.mocked(reportActions.getDailyReport).mockResolvedValue({
      success: true,
      data: singleDayReport,
    });

    render(<ReportsClient />);

    expect(reportActions.getDailyReport).toHaveBeenCalledTimes(1);
    expect(reportActions.getDailyReport).toHaveBeenCalledWith(undefined);
    expect(await screen.findByText('Fri, 6 Nov')).toBeInTheDocument();
    expect(screen.getAllByText('42').length).toBeGreaterThanOrEqual(1);
  });

  it('passes URL start/end searchParams when fetching on mount without initialData', async () => {
    navMocks.searchParams = new URLSearchParams('start=2026-12-10&end=2026-12-12');
    vi.mocked(reportActions.getDailyReport).mockResolvedValue({
      success: true,
      data: multiDayReport,
    });

    render(<ReportsClient />);

    await waitFor(() =>
      expect(reportActions.getDailyReport).toHaveBeenCalledWith({
        start: '2026-12-10',
        end: '2026-12-12',
      }),
    );
    expect(await screen.findByText(/Daily Breakdown — 10 Dec 2026 – 12 Dec 2026/)).toBeInTheDocument();
  });

  it('renders the error banner when the error prop is provided and skips client fetch', () => {
    render(<ReportsClient error="Session expired" />);
    expect(reportActions.getDailyReport).toHaveBeenCalledTimes(0);
    expect(screen.getByText('Could not load reports')).toBeInTheDocument();
    expect(screen.getByText('Session expired')).toBeInTheDocument();
  });

  it('renders the error banner when the client fetch fails', async () => {
    vi.mocked(reportActions.getDailyReport).mockResolvedValueOnce({
      success: false,
      error: 'Database unavailable',
    });

    render(<ReportsClient />);
    expect(await screen.findByText('Could not load reports')).toBeInTheDocument();
    expect(screen.getByText('Database unavailable')).toBeInTheDocument();
  });

  it('shows the current range in the picker inputs', () => {
    render(<ReportsClient initialData={multiDayReport} />);

    expect((screen.getByTestId('report-range-start') as HTMLInputElement).value).toBe('2026-12-10');
    expect((screen.getByTestId('report-range-end') as HTMLInputElement).value).toBe('2026-12-12');
  });

  it('applying a range updates URL query (preserving tenant path and other params), fetches the range, and re-renders', async () => {
    navMocks.pathname = '/spice-garden/admin/reports';
    navMocks.searchParams = new URLSearchParams('foo=bar');

    const nextReport: reportActions.DailyReport = {
      range: { start: '2026-12-03', end: '2026-12-05' },
      totals: {
        totalOrders: 8,
        totalRevenue: 1950,
        ordersByStatus: { delivered: 6, preparing: 2 },
      },
      days: [
        { date: '2026-12-03', orderCount: 3, revenue: 700, riderPayout: 90, netMargin: 640 },
        { date: '2026-12-04', orderCount: 2, revenue: 450, riderPayout: 60, netMargin: 410 },
        { date: '2026-12-05', orderCount: 3, revenue: 800, riderPayout: 100, netMargin: 730 },
      ],
    };
    vi.mocked(reportActions.getDailyReport).mockResolvedValueOnce({
      success: true,
      data: nextReport,
    });

    render(<ReportsClient initialData={multiDayReport} />);

    selectRange('2026-12-03', '2026-12-05');

    expect(navMocks.push).toHaveBeenCalledWith(
      '/spice-garden/admin/reports?foo=bar&start=2026-12-03&end=2026-12-05',
      { scroll: false },
    );
    expect(reportActions.getDailyReport).toHaveBeenCalledWith({
      start: '2026-12-03',
      end: '2026-12-05',
    });

    expect(await screen.findByText(/Daily Breakdown — 3 Dec 2026 – 5 Dec 2026/)).toBeInTheDocument();
    expect(screen.getByText(/Orders by Status — 3 Dec 2026 – 5 Dec 2026/)).toBeInTheDocument();
    expect(screen.getByText('₹1,950')).toBeInTheDocument();
    expect(screen.getByText('preparing: 2')).toBeInTheDocument();
    expect((screen.getByTestId('report-range-start') as HTMLInputElement).value).toBe('2026-12-03');
    expect((screen.getByTestId('report-range-end') as HTMLInputElement).value).toBe('2026-12-05');

    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(4);
    expect(within(table).getByText('Thu, 3 Dec')).toBeInTheDocument();
    expect(within(table).getByText('Fri, 4 Dec')).toBeInTheDocument();
    expect(within(table).getByText('Sat, 5 Dec')).toBeInTheDocument();
  });

  it('defaults the push pathname to /admin/reports when usePathname is empty', () => {
    navMocks.pathname = '';
    vi.mocked(reportActions.getDailyReport).mockResolvedValue({
      success: true,
      data: singleDayReport,
    });

    render(<ReportsClient initialData={multiDayReport} />);
    selectRange('2026-11-06', '2026-11-06');

    expect(navMocks.push).toHaveBeenCalledWith(
      '/admin/reports?start=2026-11-06&end=2026-11-06',
      { scroll: false },
    );
  });

  it('syncs the displayed report when initialData updates (back/forward or server navigation) and skips a duplicate fetch', () => {
    const { rerender } = render(<ReportsClient initialData={multiDayReport} />);

    rerender(<ReportsClient initialData={singleDayReport} />);

    expect(screen.getByText('Fri, 6 Nov')).toBeInTheDocument();
    expect(screen.getByText(/Daily Breakdown — 6 Nov 2026/)).toBeInTheDocument();
    expect(reportActions.getDailyReport).not.toHaveBeenCalled();
  });

  it('fetches the new range once when the URL search params change (e.g. back/forward without new initialData)', async () => {
    const nextReport: reportActions.DailyReport = {
      range: { start: '2026-12-01', end: '2026-12-02' },
      totals: { totalOrders: 2, totalRevenue: 300, ordersByStatus: { delivered: 2 } },
      days: [
        { date: '2026-12-01', orderCount: 1, revenue: 100, riderPayout: 10, netMargin: 90 },
        { date: '2026-12-02', orderCount: 1, revenue: 200, riderPayout: 20, netMargin: 180 },
      ],
    };
    vi.mocked(reportActions.getDailyReport).mockResolvedValueOnce({
      success: true,
      data: nextReport,
    });

    const { rerender } = render(<ReportsClient initialData={multiDayReport} />);
    expect(reportActions.getDailyReport).toHaveBeenCalledTimes(0);

    navMocks.searchParams = new URLSearchParams('start=2026-12-01&end=2026-12-02');
    rerender(<ReportsClient initialData={multiDayReport} />);

    await waitFor(() =>
      expect(reportActions.getDailyReport).toHaveBeenCalledWith({
        start: '2026-12-01',
        end: '2026-12-02',
      }),
    );
    expect(reportActions.getDailyReport).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/Daily Breakdown — 1 Dec 2026 – 2 Dec 2026/)).toBeInTheDocument();
  });

  it('guards against stale responses when range selections overlap', async () => {
    let resolveSlow!: (value: { success: boolean; data: reportActions.DailyReport }) => void;
    const slowPromise = new Promise<{ success: boolean; data: reportActions.DailyReport }>(
      (resolve) => {
        resolveSlow = resolve;
      },
    );
    const fastReport: reportActions.DailyReport = {
      range: { start: '2026-12-04', end: '2026-12-04' },
      totals: { totalOrders: 7, totalRevenue: 777, ordersByStatus: { delivered: 7 } },
      days: [
        { date: '2026-12-04', orderCount: 7, revenue: 777, riderPayout: 70, netMargin: 707 },
      ],
    };
    const slowReport: reportActions.DailyReport = {
      range: { start: '2026-12-03', end: '2026-12-03' },
      totals: { totalOrders: 99, totalRevenue: 999, ordersByStatus: { cancelled: 99 } },
      days: [
        { date: '2026-12-03', orderCount: 99, revenue: 999, riderPayout: 0, netMargin: 999 },
      ],
    };

    vi.mocked(reportActions.getDailyReport)
      .mockReturnValueOnce(slowPromise)
      .mockResolvedValueOnce({ success: true, data: fastReport });

    render(<ReportsClient initialData={multiDayReport} />);

    selectRange('2026-12-03', '2026-12-03');
    selectRange('2026-12-04', '2026-12-04');

    expect(await screen.findByText(/Daily Breakdown — 4 Dec 2026/)).toBeInTheDocument();
    expect(screen.getAllByText('₹777').length).toBeGreaterThanOrEqual(1);

    await act(async () => {
      resolveSlow({ success: true, data: slowReport });
      await slowPromise;
    });

    // The stale response for 2026-12-03 must not overwrite the newer 2026-12-04 result.
    expect(screen.getByText(/Daily Breakdown — 4 Dec 2026/)).toBeInTheDocument();
    expect(screen.getAllByText('₹777').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText(/Daily Breakdown — 3 Dec 2026/)).not.toBeInTheDocument();
    expect(screen.queryByText('₹999')).not.toBeInTheDocument();
  });

  it('shows an error when a client range fetch fails', async () => {
    vi.mocked(reportActions.getDailyReport).mockResolvedValueOnce({
      success: false,
      error: 'Range unavailable',
    });

    render(<ReportsClient initialData={multiDayReport} />);
    selectRange('2026-12-01', '2026-12-02');

    expect(await screen.findByText('Could not load reports')).toBeInTheDocument();
    expect(screen.getByText('Range unavailable')).toBeInTheDocument();
  });

  it('AdminReportsPage default view renders the server-loaded 7-day range', async () => {
    const defaultSevenDayReport: reportActions.DailyReport = {
      range: { start: '2026-12-12', end: '2026-12-18' },
      totals: {
        totalOrders: 9,
        totalRevenue: 2100,
        ordersByStatus: { delivered: 7, cancelled: 2 },
      },
      days: [
        { date: '2026-12-12', orderCount: 1, revenue: 300, riderPayout: 40, netMargin: 280 },
        { date: '2026-12-13', orderCount: 0, revenue: 0, riderPayout: 0, netMargin: 0 },
        { date: '2026-12-14', orderCount: 2, revenue: 500, riderPayout: 60, netMargin: 480 },
        { date: '2026-12-15', orderCount: 0, revenue: 0, riderPayout: 0, netMargin: 0 },
        { date: '2026-12-16', orderCount: 1, revenue: 200, riderPayout: 30, netMargin: 190 },
        { date: '2026-12-17', orderCount: 2, revenue: 400, riderPayout: 50, netMargin: 370 },
        { date: '2026-12-18', orderCount: 3, revenue: 700, riderPayout: 90, netMargin: 650 },
      ],
    };
    vi.mocked(reportActions.getDailyReport).mockResolvedValueOnce({
      success: true,
      data: defaultSevenDayReport,
    });

    const ui = await AdminReportsPage();
    render(ui);

    expect(reportActions.getDailyReport).toHaveBeenCalledWith(undefined);
    expect(screen.getByText(/Daily Breakdown — 12 Dec 2026 – 18 Dec 2026/)).toBeInTheDocument();
    expect(screen.getByText(/Orders by Status — 12 Dec 2026 – 18 Dec 2026/)).toBeInTheDocument();
    expect(screen.getByText('₹2,100')).toBeInTheDocument();
    expect(screen.getByText('9')).toBeInTheDocument();
    expect(screen.getByText('delivered: 7')).toBeInTheDocument();
    expect(screen.getByText('cancelled: 2')).toBeInTheDocument();

    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(8);
    expect(within(table).getByText('Fri, 18 Dec')).toBeInTheDocument();
    expect(within(table).getByText('₹90')).toBeInTheDocument();
  });

  it('AdminReportsPage passes validated single-string start/end searchParams to getDailyReport', async () => {
    vi.mocked(reportActions.getDailyReport).mockResolvedValueOnce({
      success: true,
      data: multiDayReport,
    });

    const ui = await AdminReportsPage({
      searchParams: Promise.resolve({ start: ' 2026-12-10 ', end: '2026-12-12' }),
    });
    render(ui);

    expect(reportActions.getDailyReport).toHaveBeenCalledWith({
      start: '2026-12-10',
      end: '2026-12-12',
    });
    expect(screen.getByText(/Daily Breakdown — 10 Dec 2026 – 12 Dec 2026/)).toBeInTheDocument();
  });

  it('AdminReportsPage ignores array or blank searchParams and falls back to the default range', async () => {
    vi.mocked(reportActions.getDailyReport).mockResolvedValueOnce({
      success: true,
      data: multiDayReport,
    });

    const ui = await AdminReportsPage({
      searchParams: Promise.resolve({
        start: ['2026-12-01', '2026-12-02'],
        end: '   ',
      }),
    });
    render(ui);

    expect(reportActions.getDailyReport).toHaveBeenCalledWith(undefined);
  });
});
