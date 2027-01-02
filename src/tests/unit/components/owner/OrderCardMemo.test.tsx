import React, { useState } from 'react';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, describe, it, expect, vi } from 'vitest';

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/app/actions/ownerActions', () => ({
  getRiderInfoById: vi.fn().mockResolvedValue(null),
}));

import OrderCard from '@/components/owner/OrderCard';
import { toOrderRecord, type OrderRow } from '@/types/orders';

function createMockOrderRow(overrides: Partial<OrderRow> = {}): OrderRow {
  return {
    id: '11111111-2222-3333-4444-555555555555',
    friendly_id: '#GR-1001',
    customer_name: 'Jane Doe',
    customer_phone: '9876543210',
    delivery_address: '123 MG Road, Bengaluru',
    order_status: 'ready',
    payment_status: 'pending',
    payment_method: 'cod',
    total_amount: 450,
    items: [{ name: 'Masala Dosa', quantity: 2, price: 225 }],
    created_at: '2026-09-20T00:00:00Z',
    updated_at: '2026-09-20T00:00:00Z',
    batch_id: null,
    delivery_coordinates: null,
    distance_km: 2.5,
    duration_seconds: null,
    eta_last_updated: null,
    eta_minutes: null,
    lat: 12.9716,
    lng: 77.5946,
    latest_lat: null,
    latest_lng: null,
    last_location_timestamp: null,
    razorpay_order_id: null,
    razorpay_payment_id: null,
    rider_id: null,
    rider_phone: null,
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

const baseOrder = toOrderRecord(createMockOrderRow({ order_status: 'ready', rider_id: null }));

vi.mock('@/components/owner/RiderPanel', () => ({ default: () => <div data-testid="rider-panel" /> }));
vi.mock('@/components/owner/RapidoDispatch', () => ({ default: () => <div data-testid="rapido-dispatch" /> }));

const onAccept = vi.fn();
const onFoodReady = vi.fn();
const onDispatch = vi.fn();

// Harness fix: brief's Profiler harness counts subtree commits and is flawed (observed +2 renders even with memo).
// Genuine memo assertion: patch the memoized inner to count only when React actually invokes the component.
// When props are referentially equal, memo bails out and inner is not called.

const renderCount = { current: 0 };
const memoInner = (OrderCard as unknown as { type?: (props: unknown) => React.ReactNode }).type;
if (memoInner) {
  const original = memoInner;
  (OrderCard as unknown as { type: unknown }).type = (props: unknown) => {
    renderCount.current += 1;
    return (original as (p: unknown) => React.ReactNode)(props);
  };
} else {
  // Fallback: if not memo (should not happen after D2), count via wrapper — still verifies no extra renders
  // This branch would fail to detect memo, but D2 must ship memo.
}

function Harness() {
  const [, bump] = useState(0);
  return (
    <>
      <button onClick={() => bump((n) => n + 1)}>bump</button>
      <OrderCard order={baseOrder} updating={false} onAccept={onAccept} onFoodReady={onFoodReady} onDispatch={onDispatch} />
    </>
  );
}

describe('OrderCard memoization (BUG-063)', () => {
  it('does not re-render when the parent re-renders with identical props', () => {
    renderCount.current = 0;
    const { unmount } = render(<Harness />);
    const initial = renderCount.current;
    // initial should be 1 (mount)
    expect(initial).toBe(1);
    fireEvent.click(screen.getByText('bump'));
    fireEvent.click(screen.getByText('bump'));
    expect(renderCount.current).toBe(initial); // memo blocks both parent re-renders
    unmount();
  });
});


describe('OrderCard cancellation', () => {
  afterEach(cleanup);

  it.each(['preparing', 'ready'])('asks for a reason and confirmation on a %s order', async (order_status) => {
    const onCancel = vi.fn().mockResolvedValue(true);
    const order = toOrderRecord(createMockOrderRow({ order_status }));
    render(
      <OrderCard order={order} updating={false}
        onAccept={onAccept} onFoodReady={onFoodReady} onDispatch={onDispatch} onCancelOrder={onCancel} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel order' }));
    const confirm = screen.getByRole('button', { name: 'Confirm cancellation' });
    expect(confirm).toBeDisabled();
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('textbox', { name: 'Cancellation reason' }), {
      target: { value: '  Oven broke  ' },
    });
    fireEvent.click(confirm);
    await waitFor(() => expect(onCancel).toHaveBeenCalledWith(order.id, 'Oven broke'));
  });

  it('allows owner cancellation on a released confirmed order', async () => {
    const onCancel = vi.fn().mockResolvedValue(true);
    const order = toOrderRecord(
      createMockOrderRow({
        order_status: 'confirmed',
        payment_method: 'online',
        payment_status: 'paid',
        paid_at: new Date(Date.now() - 60_000).toISOString(),
        created_at: new Date(Date.now() - 60_000).toISOString(),
      }),
    );
    render(
      <OrderCard order={order} updating={false}
        onAccept={onAccept} onFoodReady={onFoodReady} onDispatch={onDispatch} onCancelOrder={onCancel} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel order' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Cancellation reason' }), {
      target: { value: 'Out of stock' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm cancellation' }));
    await waitFor(() => expect(onCancel).toHaveBeenCalledWith(order.id, 'Out of stock'));
  });

  it('hides the cancel control on a confirmed order still inside the release window', () => {
    const createdAt = new Date(Date.now() - 5_000).toISOString();
    const order = toOrderRecord(
      createMockOrderRow({
        order_status: 'confirmed',
        payment_method: 'online',
        payment_status: 'paid',
        paid_at: createdAt,
        created_at: createdAt,
      }),
    );
    render(
      <OrderCard order={order} updating={false}
        onAccept={onAccept} onFoodReady={onFoodReady} onDispatch={onDispatch} onCancelOrder={vi.fn()} />
    );
    expect(screen.queryByRole('button', { name: 'Cancel order' })).toBeNull();
  });

  it.each(['created', 'out_for_delivery', 'delivered', 'cancelled'])(
    'hides the cancel control on a %s order',
    (order_status) => {
      const order = toOrderRecord(createMockOrderRow({ order_status }));
      render(
        <OrderCard order={order} updating={false}
          onAccept={onAccept} onFoodReady={onFoodReady} onDispatch={onDispatch} onCancelOrder={vi.fn()} />
      );
      expect(screen.queryByRole('button', { name: 'Cancel order' })).toBeNull();
    },
  );
});
