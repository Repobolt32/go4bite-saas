import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import ReportsClient from '@/components/admin/ReportsClient';
import * as reportActions from '@/app/actions/reportActions';

vi.mock('@/app/actions/reportActions', () => ({
  getDailyReport: vi.fn(),
}));

const mockReport: reportActions.DailyReport = {
  today: {
    totalOrders: 42,
    totalRevenue: 8500,
    ordersByStatus: {
      delivered: 38,
      cancelled: 4,
    },
  },
  weekly: [
    {
      date: '2026-11-06',
      orderCount: 42,
      revenue: 8500,
      riderPayout: 1200,
      netMargin: 7300,
    },
  ],
};

describe('ReportsClient performance and data fetching', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders rows immediately and calls getDailyReport 0 times when initialData is provided', () => {
    render(<ReportsClient initialData={mockReport} />);

    expect(reportActions.getDailyReport).toHaveBeenCalledTimes(0);
    expect(screen.getAllByText('42').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Fri, 6 Nov')).toBeInTheDocument();
  });

  it('calls getDailyReport exactly once when initialData is not provided', async () => {
    vi.mocked(reportActions.getDailyReport).mockResolvedValue({
      success: true,
      data: mockReport,
    });

    render(<ReportsClient />);

    expect(reportActions.getDailyReport).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('Fri, 6 Nov')).toBeInTheDocument();
    expect(screen.getAllByText('42').length).toBeGreaterThanOrEqual(1);
  });
});
