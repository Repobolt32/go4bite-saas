import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('framer-motion', () => ({
  motion: {
    div: 'div',
    button: 'button',
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
}));

import OrderCard from '@/components/owner/OrderCard';
import { toOrderRecord, type OrderRow } from '@/types/orders';
import type { LostBatchAlert } from '@/app/actions/ownerActions';

function heldSoloRow(overrides: Record<string, unknown>): OrderRow {
  return {
    id: '11111111-2222-3333-4444-555555555555',
    friendly_id: '#GR-1001',
    customer_name: 'Held Customer',
    customer_phone: '9876543210',
    delivery_address: '123 Test St',
    order_status: 'preparing',
    payment_status: 'paid',
    payment_method: 'online',
    total_amount: 500,
    items: [{ name: 'Test Item', quantity: 2, price: 250 }],
    created_at: '2026-05-19T10:00:00Z',
    updated_at: '2026-05-19T10:00:00Z',
    batch_id: null,
    delivery_coordinates: null,
    distance_km: 1.5,
    duration_seconds: null,
    eta_last_updated: null,
    eta_minutes: null,
    lat: 24.8,
    lng: 85.02,
    latest_lat: null,
    latest_lng: null,
    last_location_timestamp: null,
    razorpay_order_id: null,
    razorpay_payment_id: null,
    rider_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    rider_phone: '9999999999',
    rider_accepted_at: null,
    rider_earning: null,
    rider_started_at: null,
    tracking_url: null,
    delivered_at: null,
    accepted_at: null,
    prep_deadline: null,
    food_ready_at: null,
    ...overrides,
  } as unknown as OrderRow;
}

const mergeAlert: LostBatchAlert = {
  kind: 'merge',
  riderId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  riderName: 'Rider X',
  orderAId: '11111111-2222-3333-4444-555555555555',
  orderBId: '22222222-3333-4444-5555-666666666666',
  tripKm: 2.0,
  soloA: 34,
  soloB: 39,
  tripEarning: 65,
  ownerSaving: 8,
};

const noop = () => {};

describe('OrderCard merge banner (post-hoc merge)', () => {
  it('shows the merge banner with rider name and saving', () => {
    const order = toOrderRecord(heldSoloRow({}));
    render(
      <OrderCard
        order={order}
        updating={false}
        onAccept={noop}
        onFoodReady={noop}
        onDispatch={noop}
        mergeAlert={mergeAlert}
        onMerge={noop}
      />,
    );
    expect(
      screen.getByText(/Both stops already with Rider X — tap Merge to combine into 1 trip\./),
    ).toBeDefined();
  });

  it('discloses Solo ₹X+₹Y → Trip ₹T pay math', () => {
    const order = toOrderRecord(heldSoloRow({}));
    render(
      <OrderCard
        order={order}
        updating={false}
        onAccept={noop}
        onFoodReady={noop}
        onDispatch={noop}
        mergeAlert={mergeAlert}
        onMerge={noop}
      />,
    );
    expect(screen.getByText(/Solo ₹34\+₹39 → Trip ₹65/)).toBeDefined();
  });

  it('shows the Start-Riding window note', () => {
    const order = toOrderRecord(heldSoloRow({}));
    render(
      <OrderCard
        order={order}
        updating={false}
        onAccept={noop}
        onFoodReady={noop}
        onDispatch={noop}
        mergeAlert={mergeAlert}
        onMerge={noop}
      />,
    );
    expect(screen.getByText(/window closes when rider taps Start Riding/)).toBeDefined();
  });

  it('calls onMerge with (orderAId, orderBId) on Merge tap', () => {
    const onMerge = vi.fn();
    const order = toOrderRecord(heldSoloRow({}));
    render(
      <OrderCard
        order={order}
        updating={false}
        onAccept={noop}
        onFoodReady={noop}
        onDispatch={noop}
        mergeAlert={mergeAlert}
        onMerge={onMerge}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Merge into 1 trip/ }));
    expect(onMerge).toHaveBeenCalledWith(
      '11111111-2222-3333-4444-555555555555',
      '22222222-3333-4444-5555-666666666666',
    );
  });

  it('is dismissible', () => {
    const order = toOrderRecord(heldSoloRow({}));
    const { queryByText } = render(
      <OrderCard
        order={order}
        updating={false}
        onAccept={noop}
        onFoodReady={noop}
        onDispatch={noop}
        mergeAlert={mergeAlert}
        onMerge={noop}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Not now/ }));
    expect(
      queryByText(/Both stops already with Rider X/),
    ).toBeNull();
  });

  it('renders no merge banner without an alert and never renders ##', () => {
    const order = toOrderRecord(heldSoloRow({ friendly_id: '#GR-1001' }));
    const { container } = render(
      <OrderCard
        order={order}
        updating={false}
        onAccept={noop}
        onFoodReady={noop}
        onDispatch={noop}
      />,
    );
    expect(screen.queryByText(/Both stops already with/)).toBeNull();
    expect(container.innerHTML).not.toContain('##');
  });
});
