import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import HistoryView from './HistoryView';

vi.mock('framer-motion', () => ({
  motion: { div: 'div' },
}));

const mockOrders = [
  {
    id: 'order-12345678',
    friendly_id: '1001',
    customer_name: 'John Doe',
    delivery_address: '123 Main St, Mumbai',
    distance_km: 2.5,
    rider_earning: 45,
    delivered_at: new Date(Date.now() - 30 * 60000).toISOString(), // 30 minutes ago
    updated_at: new Date(Date.now() - 30 * 60000).toISOString(),
    order_status: 'delivered',
  },
  {
    id: 'order-22222222',
    friendly_id: null,
    customer_name: '',
    delivery_address: '',
    distance_km: null,
    rider_earning: null,
    delivered_at: new Date(Date.now() - 2 * 3600000).toISOString(), // 2 hours ago
    updated_at: new Date(Date.now() - 2 * 3600000).toISOString(),
    order_status: 'delivered',
  },
];

describe('HistoryView', () => {
  it('should render loading skeleton when loading', () => {
    render(<HistoryView orders={[]} loading={true} />);
    
    // Check that there is no title or content, but loading placeholder exists
    expect(screen.queryByText('Last 24 Hours')).not.toBeInTheDocument();
  });

  it('should render empty state when no orders are present', () => {
    render(<HistoryView orders={[]} loading={false} />);

    expect(screen.getByText('Last 24 Hours')).toBeInTheDocument();
    expect(screen.getByText('No trips in the last 24 hours')).toBeInTheDocument();
  });

  it('should render list of orders with formatted times and default fallbacks', () => {
    render(<HistoryView orders={mockOrders} loading={false} />);

    // Order 1 (complete details, <1 hr ago)
    expect(screen.getByText('#1001')).toBeInTheDocument();
    expect(screen.getByText('John Doe')).toBeInTheDocument();
    expect(screen.getByText('123 Main St, Mumbai')).toBeInTheDocument();
    expect(screen.getAllByText(/Distance:/)[0]).toBeInTheDocument();
    expect(screen.getByText('2.5 km')).toBeInTheDocument();
    expect(screen.getByText('₹45')).toBeInTheDocument();
    expect(screen.getByText('30m ago')).toBeInTheDocument();

    // Order 2 (missing details/fallbacks, >1 hr ago)
    expect(screen.getByText('#order-22')).toBeInTheDocument(); // fallback to id slice (first 8 chars of 'order-22222222')
    expect(screen.getByText('Guest')).toBeInTheDocument(); // fallback customer name
    expect(screen.getByText('No address')).toBeInTheDocument(); // fallback address
    expect(screen.getAllByText(/Distance:/)[1]).toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument(); // fallback distance
    expect(screen.getByText('₹0')).toBeInTheDocument(); // fallback earning
    expect(screen.queryByText('Cancelled')).not.toBeInTheDocument();
  });

  it('falls back to tenant payoutConfig when rider_earning is null and distance_km is present', () => {
    render(
      <HistoryView
        orders={[
          {
            id: 'order-legacy',
            friendly_id: '3001',
            customer_name: 'Legacy User',
            delivery_address: '10 Main Rd',
            distance_km: 3,
            rider_earning: null,
            delivered_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            order_status: 'delivered',
          },
        ]}
        loading={false}
        payoutConfig={{ perKmRate: 15 }}
      />
    );

    expect(screen.getByText('₹45')).toBeInTheDocument();
  });

  it('renders a paid cancelled trip with a badge and the updated_at time', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-13T12:00:00.000Z'));
    try {
      const cancelledOrder = {
        id: 'order-cancelled-1',
        friendly_id: '2001',
        customer_name: 'Ravi',
        delivery_address: '5 Park St',
        distance_km: 4,
        rider_earning: 48,
        // Cancellation clears delivered_at; the paid timestamp is updated_at.
        delivered_at: null,
        updated_at: new Date('2026-12-13T11:40:00.000Z').toISOString(), // 20 minutes ago
        order_status: 'cancelled',
      };

      render(<HistoryView orders={[cancelledOrder]} loading={false} />);

      expect(screen.getByText('Cancelled')).toBeInTheDocument();
      expect(screen.getByText('20m ago')).toBeInTheDocument();
      expect(screen.queryByText('Unknown')).not.toBeInTheDocument();
      expect(screen.getByText('₹48')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('should format delivered dates correctly based on the 1-hour boundary', () => {
    const now = Date.now();
    const customOrders = [
      {
        id: 'order-3',
        friendly_id: '1003',
        customer_name: 'Bob',
        delivery_address: 'Home',
        distance_km: 1.0,
        rider_earning: 30,
        delivered_at: new Date(now - 59 * 60000).toISOString(), // 59 mins ago (relative)
        updated_at: new Date(now - 59 * 60000).toISOString(),
        order_status: 'delivered',
      },
      {
        id: 'order-4',
        friendly_id: '1004',
        customer_name: 'Alice',
        delivery_address: 'Work',
        distance_km: 2.0,
        rider_earning: 40,
        delivered_at: new Date(now - 60 * 60000).toISOString(), // 60 mins ago (should be absolute clock time)
        updated_at: new Date(now - 60 * 60000).toISOString(),
        order_status: 'delivered',
      },
    ];

    render(<HistoryView orders={customOrders} loading={false} />);

    expect(screen.getByText('59m ago')).toBeInTheDocument();
    
    // Check that absolute clock is rendered for 60m ago
    const deliveredAt = new Date(now - 60 * 60000);
    let hours = deliveredAt.getHours();
    const minutes = String(deliveredAt.getMinutes()).padStart(2, '0');
    const amamp = hours >= 12 ? 'PM' : 'AM';
    hours = hours % 12;
    hours = hours ? hours : 12;
    const expectedTime = `${String(hours).padStart(2, '0')}:${minutes} ${amamp}`;
    
    expect(screen.getByText(expectedTime)).toBeInTheDocument();
  });

  it('renders history-error and history-retry without empty state when error is set and orders is empty', () => {
    const onRetry = vi.fn();
    render(
      <HistoryView
        orders={[]}
        loading={false}
        error="History request timed out. Please try again."
        onRetry={onRetry}
      />,
    );

    const errBox = screen.getByTestId('history-error');
    expect(errBox).toBeInTheDocument();
    expect(errBox).toHaveTextContent('History request timed out. Please try again.');
    expect(screen.queryByText('No trips in the last 24 hours')).not.toBeInTheDocument();

    const retryBtn = screen.getByTestId('history-retry');
    expect(retryBtn).toBeInTheDocument();
    fireEvent.click(retryBtn);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('renders history-error banner above existing orders when error is set and orders are present', () => {
    const onRetry = vi.fn();
    render(
      <HistoryView
        orders={mockOrders}
        loading={false}
        error="Could not refresh history."
        onRetry={onRetry}
      />,
    );

    const errBox = screen.getByTestId('history-error');
    expect(errBox).toBeInTheDocument();
    expect(errBox).toHaveTextContent('Could not refresh history.');
    expect(screen.getByText('#1001')).toBeInTheDocument();
    expect(screen.getByText('John Doe')).toBeInTheDocument();

    const retryBtn = screen.getByTestId('history-retry');
    fireEvent.click(retryBtn);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('renders loading skeleton when loading is true even if error is set', () => {
    render(
      <HistoryView
        orders={[]}
        loading={true}
        error="Previous error"
        onRetry={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('history-error')).not.toBeInTheDocument();
    expect(screen.queryByText('Last 24 Hours')).not.toBeInTheDocument();
  });

  it('shows total order earning without component breakdown labels', () => {
    render(<HistoryView orders={mockOrders} loading={false} />);

    expect(screen.getByText('₹45')).toBeInTheDocument();
    expect(screen.queryByText(/Base pay|Return pay|Peak pay/i)).not.toBeInTheDocument();
  });
});
