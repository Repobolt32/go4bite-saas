import { render, screen, act, within, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import RiderPayoutsPanel from './RiderPayoutsPanel';

const mocks = vi.hoisted(() => ({
  getWeeklyRiderPayouts: vi.fn(),
  settleWeeklyPayout: vi.fn(),
  getCurrentWeekRange: vi.fn(),
}));

vi.mock('@/app/actions/ownerActions', () => ({
  getWeeklyRiderPayouts: mocks.getWeeklyRiderPayouts,
}));

vi.mock('@/app/actions/settlementActions', () => ({
  settleWeeklyPayout: mocks.settleWeeklyPayout,
}));

vi.mock('@/lib/weekRange', () => ({
  getCurrentWeekRange: mocks.getCurrentWeekRange,
}));

vi.mock('lucide-react', async (importOriginal) => {
  const actual = await importOriginal() as Record<string, unknown>;
  return {
    ...actual,
    Bike: () => null,
    Check: () => null,
    Clock: () => null,
    AlertCircle: () => null,
  };
});

describe('RiderPayoutsPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCurrentWeekRange.mockReturnValue({ weekStart: '2026-06-15', weekEnd: '2026-06-21' });
    mocks.settleWeeklyPayout.mockResolvedValue({ success: true });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
  });

  it('should show loading skeleton while fetching', () => {
    mocks.getWeeklyRiderPayouts.mockReturnValue(new Promise(() => {}));

    render(<RiderPayoutsPanel />);

    const loadingEls = document.querySelectorAll('.animate-pulse');
    expect(loadingEls.length).toBeGreaterThan(0);
  });

  it('should show empty state when payouts array is empty', async () => {
    mocks.getWeeklyRiderPayouts.mockResolvedValue({ success: true, data: [] });

    await act(async () => {
      render(<RiderPayoutsPanel />);
    });

    expect(screen.getByText('No rider payouts this week')).toBeInTheDocument();
  });

  it('should show empty state when response has no success/data', async () => {
    mocks.getWeeklyRiderPayouts.mockResolvedValue({ success: false, error: 'error' });

    await act(async () => {
      render(<RiderPayoutsPanel />);
    });

    expect(screen.getByText('No rider payouts this week')).toBeInTheDocument();
  });

  it('should show empty state when success but no data', async () => {
    mocks.getWeeklyRiderPayouts.mockResolvedValue({ success: true });

    await act(async () => {
      render(<RiderPayoutsPanel />);
    });

    expect(screen.getByText('No rider payouts this week')).toBeInTheDocument();
  });

  it('should render payout rows for each rider', async () => {
    mocks.getWeeklyRiderPayouts.mockResolvedValue({
      success: true,
      data: [
        {
          riderId: 'rider-1',
          riderName: 'Test Rider',
          riderPhone: '9876543210',
          weekDeliveries: 20,
          weekDeliveryFees: 1500,
          weekPickupPay: 200,
          weekBonus: 200,
          weekTotalDue: 1900,
        },
        {
          riderId: 'rider-2',
          riderName: 'Second Rider',
          riderPhone: '9876543211',
          weekDeliveries: 15,
          weekDeliveryFees: 1200,
          weekPickupPay: 150,
          weekBonus: 100,
          weekTotalDue: 1450,
        },
      ],
    });

    await act(async () => {
      render(<RiderPayoutsPanel />);
    });

    expect(screen.getByText('Rider Payouts (This Week)')).toBeInTheDocument();
    expect(screen.getByText('Test Rider')).toBeInTheDocument();
    expect(screen.getByText('Second Rider')).toBeInTheDocument();
    expect(screen.getByText('9876543210')).toBeInTheDocument();
    expect(screen.getByText('9876543211')).toBeInTheDocument();
  });

  it('should render all table headers', async () => {
    mocks.getWeeklyRiderPayouts.mockResolvedValue({
      success: true,
      data: [
        {
          riderId: 'rider-1',
          riderName: 'Header Rider',
          riderPhone: '9999999999',
          weekDeliveries: 1,
          weekDeliveryFees: 100,
          weekPickupPay: 10,
          weekBonus: 0,
          weekTotalDue: 110,
        },
      ],
    });

    await act(async () => {
      render(<RiderPayoutsPanel />);
    });

    const thead = document.querySelector('thead');
    expect(thead).toBeTruthy();
    expect(within(thead!).getByText('Rider')).toBeInTheDocument();
    expect(within(thead!).getByText('Orders')).toBeInTheDocument();
    expect(within(thead!).getByText('Base pay')).toBeInTheDocument();
    expect(within(thead!).getByText('Return pay')).toBeInTheDocument();
    expect(within(thead!).getByText('Peak pay')).toBeInTheDocument();
    expect(within(thead!).getByText('Cancelled')).toBeInTheDocument();
    expect(within(thead!).getByText('Pickup')).toBeInTheDocument();
    expect(within(thead!).getByText('Bonus')).toBeInTheDocument();
    expect(within(thead!).getByText('Penalty')).toBeInTheDocument();
    expect(within(thead!).getByText('Balance')).toBeInTheDocument();
    expect(within(thead!).getByText('Action')).toBeInTheDocument();
    expect(within(thead!).queryByText('Returns')).not.toBeInTheDocument();
    expect(within(thead!).queryByText('Debt')).not.toBeInTheDocument();
  });

  it('should calculate correct totals row across Base pay, Return pay, Peak pay, Cancelled, and Balance', async () => {
    mocks.getWeeklyRiderPayouts.mockResolvedValue({
      success: true,
      data: [
        {
          riderId: 'rider-1',
          riderName: 'A',
          riderPhone: '1',
          weekDeliveries: 10,
          weekDeliveryFees: 500,
          deliveredEarnings: 500,
          deliveredBasePay: 400,
          deliveredReturnPay: 60,
          deliveredPeakPay: 40,
          cancelledLegEarnings: 25,
          weekPickupPay: 100,
          weekBonus: 50,
          weekTotalDue: 675,
          penaltyTotal: 0,
          balance: 675,
        },
        {
          riderId: 'rider-2',
          riderName: 'B',
          riderPhone: '2',
          weekDeliveries: 20,
          weekDeliveryFees: 1000,
          deliveredEarnings: 1000,
          deliveredBasePay: 800,
          deliveredReturnPay: 140,
          deliveredPeakPay: 60,
          cancelledLegEarnings: 75,
          weekPickupPay: 200,
          weekBonus: 150,
          weekTotalDue: 1425,
          penaltyTotal: 0,
          balance: 1425,
        },
      ],
    });

    await act(async () => {
      render(<RiderPayoutsPanel />);
    });

    const tfoot = document.querySelector('tfoot');
    expect(tfoot).toBeTruthy();
    expect(within(tfoot!).getByText('Total')).toBeInTheDocument();
    expect(within(tfoot!).getByText('30')).toBeInTheDocument();
    expect(within(tfoot!).getByText('₹1,200')).toBeInTheDocument();
    expect(within(tfoot!).getAllByText('₹200').length).toBeGreaterThanOrEqual(2); // Return pay 200 & Bonus 200
    expect(within(tfoot!).getAllByText('₹100').length).toBeGreaterThanOrEqual(2); // Peak pay 100 & Cancelled 100
    expect(within(tfoot!).getByText('₹300')).toBeInTheDocument();
    expect(within(tfoot!).getByText('₹2,100')).toBeInTheDocument();
  });

  it('falls back null component fields to deliveredEarnings/weekDeliveryFees for Base pay and ₹0 for Return/Peak pay', async () => {
    mocks.getWeeklyRiderPayouts.mockResolvedValue({
      success: true,
      data: [
        {
          riderId: 'legacy-1',
          riderName: 'Legacy Rider',
          riderPhone: '9999999999',
          weekDeliveries: 2,
          weekDeliveryFees: 250,
          deliveredEarnings: 250,
          weekPickupPay: 0,
          weekBonus: 0,
          weekTotalDue: 250,
          penaltyTotal: 0,
          balance: 250,
        },
      ],
    });

    await act(async () => {
      render(<RiderPayoutsPanel />);
    });

    expect(screen.getByTestId('base-pay-legacy-1')).toHaveTextContent('₹250');
    expect(screen.getByTestId('return-pay-legacy-1')).toHaveTextContent('₹0');
    expect(screen.getByTestId('peak-pay-legacy-1')).toHaveTextContent('₹0');
    expect(screen.getByTestId('cancelled-legacy-1')).toHaveTextContent('₹0');
  });

  it('should handle zero bonus riders correctly', async () => {
    mocks.getWeeklyRiderPayouts.mockResolvedValue({
      success: true,
      data: [
        {
          riderId: 'rider-1',
          riderName: 'NoBonus Rider',
          riderPhone: '9999999999',
          weekDeliveries: 3,
          weekDeliveryFees: 200,
          weekPickupPay: 20,
          weekBonus: 0,
          weekTotalDue: 220,
        },
      ],
    });

    await act(async () => {
      render(<RiderPayoutsPanel />);
    });

    expect(screen.getByText('NoBonus Rider')).toBeInTheDocument();
    const bonusCells = screen.getAllByText('₹0');
    expect(bonusCells.length).toBeGreaterThanOrEqual(1);
  });

  it('should handle single rider with all values', async () => {
    mocks.getWeeklyRiderPayouts.mockResolvedValue({
      success: true,
      data: [
        {
          riderId: 'sol-rider',
          riderName: 'Solo Rider',
          riderPhone: '1111111111',
          weekDeliveries: 42,
          weekDeliveryFees: 3500,
          weekPickupPay: 400,
          weekBonus: 200,
          weekTotalDue: 4100,
        },
      ],
    });

    await act(async () => {
      render(<RiderPayoutsPanel />);
    });

    expect(screen.getByText('Solo Rider')).toBeInTheDocument();
    expect(screen.getAllByText('42').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('₹3,500').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('₹400').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('₹200').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('₹4,100').length).toBeGreaterThanOrEqual(1);
  });

  it('should handle response that is not in wrapper format (direct array)', async () => {
    mocks.getWeeklyRiderPayouts.mockResolvedValue([
      {
        riderId: 'rider-1',
        riderName: 'Direct Array Rider',
        riderPhone: '9999999998',
        weekDeliveries: 5,
        weekDeliveryFees: 400,
        weekPickupPay: 50,
        weekBonus: 50,
        weekTotalDue: 500,
      },
    ]);

    await act(async () => {
      render(<RiderPayoutsPanel />);
    });

    expect(screen.getByText('No rider payouts this week')).toBeInTheDocument();
  });

  it('confirm quotes remaining, not cumulative (F6)', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    mocks.getWeeklyRiderPayouts.mockResolvedValue({
      success: true,
      data: [
        {
          riderId: 'r1',
          riderName: 'Rider One',
          riderPhone: '1111111111',
          weekDeliveries: 5,
          weekDeliveryFees: 900,
          weekPickupPay: 100,
          weekBonus: 100,
          weekTotalDue: 1100,
          settledAmount: 1000,
          isSettled: false,
          remainingDue: 100,
          balance: 100,
          hasPayableActivity: true,
        },
      ],
    });

    await act(async () => {
      render(<RiderPayoutsPanel />);
    });

    const settleBtn = screen.getByRole('button', { name: /settle/i });
    await act(async () => {
      settleBtn.click();
    });

    expect(confirmSpy).toHaveBeenCalledWith(
      expect.stringMatching(/remaining.*(100|Rs 100|₹\s*100)/i)
    );
    // Ensure it does NOT quote cumulative total as the amount to settle (must contain remaining)
    const confirmMsg = confirmSpy.mock.calls[0][0] as string;
    expect(confirmMsg).not.toMatch(/Settle Rider One for ₹1,100\?/);
    confirmSpy.mockRestore();
  });

  it('shows penalty and balance columns', async () => {
    mocks.getWeeklyRiderPayouts.mockResolvedValue({
      success: true,
      data: [{
        riderId: 'rider-1', riderName: 'Rider One', riderPhone: '1',
        weekDeliveries: 5, weekDeliveryFees: 265, weekPickupPay: 0, weekBonus: 0,
        weekTotalDue: -145, penaltyTotal: 410, settledAmount: 69, settledAt: null,
        balance: -214, isSettled: false,
      }],
    });

    await act(async () => { render(<RiderPayoutsPanel />); });

    expect(screen.getByText('Penalty')).toBeInTheDocument();
    expect(screen.getByText('Balance')).toBeInTheDocument();
    expect(screen.getAllByText('₹410').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('-₹214').length).toBeGreaterThanOrEqual(1);
  });

  it('refetches immediately after a successful settle', async () => {
    mocks.getWeeklyRiderPayouts.mockResolvedValue({
      success: true,
      data: [{
        riderId: 'rider-1', riderName: 'Rider One', riderPhone: '1',
        weekDeliveries: 5, weekDeliveryFees: 265, weekPickupPay: 0, weekBonus: 0,
        weekTotalDue: 265, penaltyTotal: 0, settledAmount: 0, settledAt: null,
        balance: 265, isSettled: false, hasPayableActivity: true,
      }],
    });

    await act(async () => { render(<RiderPayoutsPanel />); });
    expect(mocks.getWeeklyRiderPayouts).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.click(screen.getByText('Settle'));
    });

    expect(mocks.settleWeeklyPayout).toHaveBeenCalledTimes(1);
    expect(mocks.getWeeklyRiderPayouts).toHaveBeenCalledTimes(2);
  });

  it('polls every 15 seconds while visible', async () => {
    vi.useFakeTimers();
    mocks.getWeeklyRiderPayouts.mockResolvedValue({ success: true, data: [] });

    await act(async () => { render(<RiderPayoutsPanel />); });
    expect(mocks.getWeeklyRiderPayouts).toHaveBeenCalledTimes(1);

    await act(async () => { vi.advanceTimersByTime(15_000); });
    expect(mocks.getWeeklyRiderPayouts).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it('shows the error banner on load failure instead of fake empty data', async () => {
    mocks.getWeeklyRiderPayouts.mockResolvedValue({
      success: false,
      error: 'Could not load rider payouts',
    });

    await act(async () => {
      render(<RiderPayoutsPanel />);
    });

    expect(screen.getByTestId('payouts-error')).toHaveTextContent('Could not load rider payouts');
  });

  it('keeps the last good rows and shows the error when a refresh fails', async () => {
    vi.useFakeTimers();
    mocks.getWeeklyRiderPayouts.mockResolvedValueOnce({
      success: true,
      data: [{
        riderId: 'rider-1', riderName: 'Rider One', riderPhone: '1',
        weekDeliveries: 1, weekDeliveryFees: 100, weekPickupPay: 0, weekBonus: 0,
        weekTotalDue: 100, penaltyTotal: 0, settledAmount: 0, balance: 100,
        isSettled: false, hasPayableActivity: true,
      }],
    });

    await act(async () => {
      render(<RiderPayoutsPanel />);
    });
    expect(screen.getByText('Rider One')).toBeInTheDocument();

    mocks.getWeeklyRiderPayouts.mockResolvedValue({
      success: false,
      error: 'Could not load rider payouts',
    });
    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });

    expect(screen.getByText('Rider One')).toBeInTheDocument();
    expect(screen.getByTestId('payouts-error')).toHaveTextContent('Could not load rider payouts');
    vi.useRealTimers();
  });

  it('disables Settle by balance and payable activity, not delivery count', async () => {
    mocks.getWeeklyRiderPayouts.mockResolvedValue({
      success: true,
      data: [
        {
          riderId: 'rider-zero', riderName: 'Zero Rider', riderPhone: '1',
          weekDeliveries: 1, weekDeliveryFees: 50, weekPickupPay: 0, weekBonus: 0,
          weekTotalDue: 50, penaltyTotal: 0, settledAmount: 50, balance: 0,
          isSettled: false, hasPayableActivity: true,
        },
        {
          riderId: 'rider-negative', riderName: 'Negative Rider', riderPhone: '2',
          weekDeliveries: 1, weekDeliveryFees: 50, weekPickupPay: 0, weekBonus: 0,
          weekTotalDue: 50, penaltyTotal: 100, settledAmount: 0, balance: -50,
          isSettled: false, hasPayableActivity: true,
        },
        {
          riderId: 'rider-positive', riderName: 'Positive Rider', riderPhone: '4',
          weekDeliveries: 1, weekDeliveryFees: 100, weekPickupPay: 0, weekBonus: 0,
          weekTotalDue: 100, penaltyTotal: 0, settledAmount: 0, balance: 100,
          isSettled: false, hasPayableActivity: true,
        },
        {
          riderId: 'rider-cent-boundary', riderName: 'Cent Boundary Rider', riderPhone: '3',
          weekDeliveries: 1, weekDeliveryFees: 50, weekPickupPay: 0, weekBonus: 0,
          weekTotalDue: 50.01, penaltyTotal: 0, settledAmount: 50, balance: 0.01,
          isSettled: false, hasPayableActivity: true,
        },
        {
          riderId: 'rider-cancelled-only', riderName: 'Cancelled Only Rider', riderPhone: '5',
          weekDeliveries: 0, weekDeliveryFees: 0, weekPickupPay: 0, weekBonus: 0,
          weekTotalDue: 49, penaltyTotal: 0, settledAmount: 0, balance: 49,
          isSettled: false, hasPayableActivity: true,
        },
        {
          riderId: 'rider-penalty-only', riderName: 'Penalty Only Rider', riderPhone: '6',
          weekDeliveries: 0, weekDeliveryFees: 0, weekPickupPay: 0, weekBonus: 0,
          weekTotalDue: 100, penaltyTotal: 0, settledAmount: 0, balance: 100,
          isSettled: false, hasPayableActivity: false,
        },
      ],
    });

    await act(async () => {
      render(<RiderPayoutsPanel />);
    });

    const buttons = screen.getAllByRole('button', { name: /settle/i });
    expect(buttons).toHaveLength(6);
    expect(buttons[0]).toBeDisabled();
    expect(buttons[1]).toBeDisabled();
    expect(buttons[2]).not.toBeDisabled();
    // Exactly 0.01 balance is still disabled (<= boundary).
    expect(buttons[3]).toBeDisabled();
    // Zero deliveries is valid when cancelled/return legs are payable.
    expect(buttons[4]).not.toBeDisabled();
    // No payable activity blocks Settle even with a positive balance.
    expect(buttons[5]).toBeDisabled();
  });
});