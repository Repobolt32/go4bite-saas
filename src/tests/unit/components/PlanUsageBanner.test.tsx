import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ getMonthlyUsage: vi.fn() }));

vi.mock('@/app/actions/usageActions', () => ({ getMonthlyUsage: mocks.getMonthlyUsage }));

import PlanUsageBanner from '@/components/owner/PlanUsageBanner';

const baseData = {
  ordersUsed: 42,
  planId: 'starter',
  planName: 'Starter',
  priceINR: 999,
  includedOrders: 250,
  unlimited: false,
  overageOrders: 0,
  overageChargeINR: 0,
  priceLocked: false,
  planExpiry: '2027-03-31',
  licenseState: 'active' as const,
  daysUntilExpiry: 200,
  istDay: 15,
  istDaysInMonth: 30,
};

describe('PlanUsageBanner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows "42 / 250" when under plan', async () => {
    mocks.getMonthlyUsage.mockResolvedValue({ success: true, data: baseData });
    render(<PlanUsageBanner />);
    expect(await screen.findByText('42 / 250')).toBeInTheDocument();
  });

  it('shows over-plan line: 62 over plan (₹155)', async () => {
    mocks.getMonthlyUsage.mockResolvedValue({
      success: true,
      data: { ...baseData, ordersUsed: 312, overageOrders: 62, overageChargeINR: 155 },
    });
    render(<PlanUsageBanner />);
    expect(await screen.findByText(/62 over plan \(₹155\)/)).toBeInTheDocument();
  });

  it('renders nothing when usage fetch fails', async () => {
    mocks.getMonthlyUsage.mockResolvedValue({ success: false, error: 'x' });
    const { container } = render(<PlanUsageBanner />);
    await waitFor(() => expect(container.innerHTML).toBe(''));
  });

  it('renders nothing when the action rejects', async () => {
    mocks.getMonthlyUsage.mockRejectedValue(new Error('boom'));
    const { container } = render(<PlanUsageBanner />);
    await waitFor(() => expect(container.innerHTML).toBe(''));
  });

  it('shows renewal notice within 3 days', async () => {
    mocks.getMonthlyUsage.mockResolvedValue({
      success: true,
      data: { ...baseData, daysUntilExpiry: 2 },
    });
    render(<PlanUsageBanner />);
    expect(await screen.findByText(/Renewal due in 2 days/)).toBeInTheDocument();
  });

  it('shows unlimited count without a denominator', async () => {
    mocks.getMonthlyUsage.mockResolvedValue({
      success: true,
      data: { ...baseData, unlimited: true, includedOrders: null, planName: 'Pro' },
    });
    render(<PlanUsageBanner />);
    expect(await screen.findByText('42')).toBeInTheDocument();
    expect(screen.getByText(/orders this month — Pro/)).toBeInTheDocument();
  });

  it('uses snapshot-provided usage without invoking getMonthlyUsage when snapshotManaged is true', () => {
    render(
      <PlanUsageBanner
        usage={{ ...baseData, ordersUsed: 77, daysUntilExpiry: 12 }}
        snapshotManaged={true}
      />,
    );
    expect(screen.getByText('77 / 250')).toBeInTheDocument();
    expect(screen.getByText('Day 15 of 30')).toBeInTheDocument();
    expect(mocks.getMonthlyUsage).not.toHaveBeenCalled();
  });

  it('renders nothing when snapshotManaged is true and no usage is available', () => {
    const { container } = render(<PlanUsageBanner usage={null} snapshotManaged={true} />);
    expect(container.innerHTML).toBe('');
    expect(mocks.getMonthlyUsage).not.toHaveBeenCalled();
  });

  it('skips the standalone fetch when usage is passed explicitly', () => {
    render(<PlanUsageBanner usage={{ ...baseData, ordersUsed: 9 }} />);
    expect(screen.getByText('9 / 250')).toBeInTheDocument();
    expect(mocks.getMonthlyUsage).not.toHaveBeenCalled();
  });
});
