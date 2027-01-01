import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import CompletedOrdersTable from '@/components/owner/CompletedOrdersTable';
import type { CompletedOrdersPage } from '@/lib/completedOrdersRead';
import { makeCompletedOrder } from '../../helpers/ownerOrderFixtures';

function page(overrides: Partial<CompletedOrdersPage> = {}): CompletedOrdersPage {
  return {
    orders: [],
    query: '',
    page: 1,
    nextPage: null,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
});

describe('CompletedOrdersTable (All Orders)', () => {
  it('renders loading, error/retry and empty states', () => {
    const onRetry = vi.fn();
    const { rerender } = render(<CompletedOrdersTable data={null} loading />);
    expect(screen.getByRole('status').textContent).toContain('Loading all orders');

    rerender(<CompletedOrdersTable data={null} error="Could not load completed orders" onRetry={onRetry} />);
    expect(screen.getByText('Could not load completed orders')).toBeTruthy();
    fireEvent.click(screen.getByText('Retry'));
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(<CompletedOrdersTable data={page()} />);
    expect(screen.getByText('No orders in this range')).toBeTruthy();

    rerender(<CompletedOrdersTable data={page({ query: 'Riya' })} searchValue="Riya" />);
    expect(screen.getByText(/No orders match/)).toBeTruthy();
    expect(screen.getByText(/Riya/)).toBeTruthy();
  });

  it('renders delivered and cancelled rows with badges, payment labels and refund lines', () => {
    const delivered = makeCompletedOrder({
      id: 'delivered-1',
      friendly_id: 'ORD-0001',
      auto_completed_at: '2027-01-01T10:00:00.000Z',
      manual_dispatch: true,
      delivery_override_at: '2027-01-01T09:40:00.000Z',
      riders: { name: 'Ravi', phone: '9000000000' },
      items: [
        { id: 'i1', name: 'Paneer', quantity: 2 },
        { id: 'i2', name: 'Naan', quantity: 1 },
      ],
    });
    const cancelledCod = makeCompletedOrder({
      id: 'cancelled-1',
      friendly_id: 'ORD-0002',
      order_status: 'cancelled',
      cancelled_by: 'owner',
      delivered_at: null,
      payment_method: 'cod',
      payment_status: 'pending',
      cancellation_refund_amount: 0,
      riders: null,
      rider_phone: null,
      rider_id: null,
      manual_dispatch: false,
      delivery_override_at: null,
    });
    render(
      <CompletedOrdersTable
        data={page({ orders: [delivered, cancelledCod] })}
      />,
    );

    const rows = screen.getAllByTestId('all-orders-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].getAttribute('data-order-id')).toBe('delivered-1');
    expect(rows[0].getAttribute('data-status')).toBe('delivered');
    const row0 = within(rows[0]);
    expect(row0.getByText('#ORD-0001')).toBeTruthy();
    expect(row0.getByText('Delivered')).toBeTruthy();
    expect(row0.getByTestId('auto-completed-badge').textContent).toContain('Auto-completed');
    expect(row0.getByText('2x Paneer, 1x Naan')).toBeTruthy();
    expect(row0.getByText('Ravi (9000000000)')).toBeTruthy();
    expect(row0.getAllByText('Dispatch').length).toBeGreaterThanOrEqual(1);
    expect(row0.getByText('Owner override')).toBeTruthy();
    expect(row0.getByText('Paid online')).toBeTruthy();
    expect(row0.queryByTestId('all-orders-refund-line')).toBeNull();

    const row1 = within(rows[1]);
    expect(row1.getByText('#ORD-0002')).toBeTruthy();
    expect(row1.getByText('Cancelled')).toBeTruthy();
    expect(row1.queryByTestId('auto-completed-badge')).toBeNull();
    expect(row1.getByText('COD')).toBeTruthy();
    expect(row1.getByText('Unassigned')).toBeTruthy();
    expect(row1.getByTestId('all-orders-refund-line').textContent).toBe('NO REFUND DUE (COD)');
    expect(rows[1].getAttribute('data-status')).toBe('cancelled');
  });

  it('formats refund lines and rider fallbacks for other order shapes', () => {
    const refundedCancelled = makeCompletedOrder({
      id: 'r1',
      order_status: 'cancelled',
      delivered_at: null,
      payment_status: 'refunded',
      refund_status: 'refunded',
      refunded_amount: 80,
      cancellation_refund_amount: 100,
      riders: null,
      rider_phone: '9333333333',
    });
    const onlineUnpaid = makeCompletedOrder({
      id: 'r2',
      payment_status: 'pending',
      riders: null,
      rider_phone: null,
      rider_id: null,
      manual_dispatch: true,
    });
    const unassigned = makeCompletedOrder({
      id: 'r3',
      riders: null,
      rider_phone: null,
      rider_id: null,
    });
    render(
      <CompletedOrdersTable data={page({ orders: [refundedCancelled, onlineUnpaid, unassigned] })} />,
    );
    const rows = screen.getAllByTestId('all-orders-row');
    expect(within(rows[0]).getByTestId('all-orders-refund-line').textContent).toBe(
      'REFUNDED (₹80) • Paid online',
    );
    expect(within(rows[0]).getByText('Refunded (Paid online)')).toBeTruthy();
    expect(within(rows[0]).getByText('9333333333')).toBeTruthy();
    expect(within(rows[1]).getByText('Dispatch')).toBeTruthy();
    expect(within(rows[1]).getByText('Online')).toBeTruthy();
    expect(within(rows[2]).getByText('Unassigned')).toBeTruthy();
    expect(within(rows[2]).getByText('Paid online')).toBeTruthy();
  });

  it('wires search, range picker and load more controls', () => {
    const onSearchValueChange = vi.fn();
    const onRangeSelect = vi.fn();
    const onLoadMore = vi.fn();
    const { rerender } = render(
      <CompletedOrdersTable
        data={page({ orders: [makeCompletedOrder()], nextPage: 2 })}
        searchValue="abc"
        onSearchValueChange={onSearchValueChange}
        range={{ start: '2026-12-20', end: '2026-12-26' }}
        onRangeSelect={onRangeSelect}
        onLoadMore={onLoadMore}
      />,
    );
    expect(screen.getByTestId('report-range-picker')).toBeTruthy();
    fireEvent.change(screen.getByTestId('all-orders-search-input'), {
      target: { value: 'Riya' },
    });
    expect(onSearchValueChange).toHaveBeenCalledWith('Riya');
    fireEvent.click(screen.getByTestId('all-orders-search-clear'));
    expect(onSearchValueChange).toHaveBeenLastCalledWith('');
    fireEvent.click(screen.getByText('Load more'));
    expect(onLoadMore).toHaveBeenCalledTimes(1);

    rerender(
      <CompletedOrdersTable
        data={page({ orders: [makeCompletedOrder()], nextPage: 2 })}
        onLoadMore={onLoadMore}
        loadingMore
        loadMoreError="Could not load more"
      />,
    );
    expect((screen.getByText('Loading...') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Could not load more')).toBeTruthy();
    expect(screen.queryByTestId('report-range-picker')).toBeNull();
  });

  it('hides load more without a next page or handler', () => {
    const { rerender } = render(
      <CompletedOrdersTable data={page({ orders: [makeCompletedOrder()], nextPage: 2 })} />,
    );
    expect(screen.queryByText('Load more')).toBeNull();
    rerender(
      <CompletedOrdersTable
        data={page({ orders: [makeCompletedOrder()], nextPage: null })}
        onLoadMore={() => {}}
      />,
    );
    expect(screen.queryByText('Load more')).toBeNull();
  });
});
