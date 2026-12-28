import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import SettlementHistory from './SettlementHistory';

const mocks = vi.hoisted(() => ({
  getSettlementHistory: vi.fn(),
}));

vi.mock('@/app/actions/settlementActions', () => ({
  getSettlementHistory: mocks.getSettlementHistory,
}));

describe('SettlementHistory', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('displays snapshotted Base pay, Return pay, and Peak pay columns alongside existing columns', async () => {
    mocks.getSettlementHistory.mockResolvedValue({
      success: true,
      data: [{
        id: 's3',
        rider_id: 'r1',
        week_start: '2026-01-19',
        week_end: '2026-01-25',
        total_deliveries: 3,
        total_earnings: 185,
        total_bonus: 0,
        total_amount: 185,
        delivered_base_pay: 120,
        delivered_return_pay: 35,
        delivered_peak_pay: 30,
        settled_at: '2026-01-25T10:00:00.000Z',
        notes: 'paid',
        riders: { name: 'Rider One', phone: '9876543210' },
      }],
    });

    render(<SettlementHistory />);

    expect(await screen.findByTestId('settlement-base-pay-s3')).toHaveTextContent('₹120');
    expect(screen.getByTestId('settlement-return-pay-s3')).toHaveTextContent('₹35');
    expect(screen.getByTestId('settlement-peak-pay-s3')).toHaveTextContent('₹30');
    expect(screen.getByTestId('settlement-paid-s3')).toHaveTextContent('₹185');
    expect(screen.getByText('Base pay')).toBeInTheDocument();
    expect(screen.getByText('Return pay')).toBeInTheDocument();
    expect(screen.getByText('Peak pay')).toBeInTheDocument();
    expect(screen.getByText('Earnings')).toBeInTheDocument();
    expect(screen.getByText('Bonus')).toBeInTheDocument();
    expect(screen.getByText('Total Paid')).toBeInTheDocument();
  });

  it('handles legacy null component rows by showing ₹0 return/peak and falling back positive total_earnings as base pay', async () => {
    mocks.getSettlementHistory.mockResolvedValue({
      success: true,
      data: [
        {
          id: 'legacy-pos',
          rider_id: 'r1',
          week_start: '2026-01-12',
          week_end: '2026-01-18',
          total_deliveries: 4,
          total_earnings: 240,
          total_bonus: 0,
          total_amount: 240,
          delivered_base_pay: null,
          delivered_return_pay: null,
          delivered_peak_pay: null,
          settled_at: '2026-01-18T10:00:00.000Z',
          notes: null,
          riders: { name: 'Legacy Positive', phone: '1111111111' },
        },
        {
          id: 'legacy-neg',
          rider_id: 'r2',
          week_start: '2026-01-12',
          week_end: '2026-01-18',
          total_deliveries: 1,
          total_earnings: -145,
          total_bonus: 0,
          total_amount: -145,
          delivered_base_pay: null,
          delivered_return_pay: null,
          delivered_peak_pay: null,
          settled_at: '2026-01-18T10:00:00.000Z',
          notes: null,
          riders: { name: 'Legacy Negative', phone: '2222222222' },
        },
        {
          id: 'cancelled-only',
          rider_id: 'r3',
          week_start: '2026-01-19',
          week_end: '2026-01-25',
          total_deliveries: 0,
          total_earnings: 49,
          total_bonus: 0,
          total_amount: 49,
          delivered_base_pay: 0,
          delivered_return_pay: 0,
          delivered_peak_pay: 0,
          settled_at: '2026-01-25T10:00:00.000Z',
          notes: null,
          riders: { name: 'Cancelled Only', phone: '3333333333' },
        },
      ],
    });

    render(<SettlementHistory />);

    expect(await screen.findByTestId('settlement-base-pay-legacy-pos')).toHaveTextContent('₹240');
    expect(screen.getByTestId('settlement-return-pay-legacy-pos')).toHaveTextContent('₹0');
    expect(screen.getByTestId('settlement-peak-pay-legacy-pos')).toHaveTextContent('₹0');

    expect(screen.getByTestId('settlement-base-pay-legacy-neg')).toHaveTextContent('₹0');
    expect(screen.getByTestId('settlement-return-pay-legacy-neg')).toHaveTextContent('₹0');
    expect(screen.getByTestId('settlement-peak-pay-legacy-neg')).toHaveTextContent('₹0');
    expect(screen.getByTestId('settlement-paid-legacy-neg')).toHaveTextContent('-₹145');

    // Non-null 0 snapshot stays ₹0 even when total_earnings is 49 from cancelled legs.
    expect(screen.getByTestId('settlement-base-pay-cancelled-only')).toHaveTextContent('₹0');

    // Search filters rows cleanly.
    fireEvent.change(screen.getByPlaceholderText('Search rider...'), { target: { value: 'Legacy Positive' } });
    expect(screen.getByText('Legacy Positive')).toBeInTheDocument();
    expect(screen.queryByText('Cancelled Only')).not.toBeInTheDocument();
  });
});
