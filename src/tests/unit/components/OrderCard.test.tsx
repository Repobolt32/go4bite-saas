import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';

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

const baseHandlers = {
  onAccept: vi.fn(),
  onFoodReady: vi.fn(),
  onDispatch: vi.fn(),
};

describe('OrderCard unified action buttons [Gap1 rev.]', () => {
  it('ready + unassigned shows Out for Delivery and fires onDispatch', () => {
    const onDispatch = vi.fn();
    const order = toOrderRecord(createMockOrderRow({ order_status: 'ready', rider_id: null }));

    render(
      <OrderCard
        order={order}
        updating={false}
        onAccept={baseHandlers.onAccept}
        onFoodReady={baseHandlers.onFoodReady}
        onDispatch={onDispatch}
        onMarkDelivered={vi.fn()}
      />
    );

    const btn = screen.getByRole('button', { name: /Manual dispatch/i });
    expect(btn).toBeInTheDocument();
    expect(btn).not.toBeDisabled();

    fireEvent.click(btn);
    expect(onDispatch).toHaveBeenCalledWith(order.id);
    expect(onDispatch).toHaveBeenCalledTimes(1);
  });

  it('ready + assigned shows Out for Delivery and fires onDispatch when clicked', () => {
    const onDispatch = vi.fn();
    const order = toOrderRecord(
      createMockOrderRow({ order_status: 'ready', rider_id: 'rider-uuid-1234' })
    );
    render(
      <OrderCard
        order={order}
        updating={false}
        onAccept={baseHandlers.onAccept}
        onFoodReady={baseHandlers.onFoodReady}
        onDispatch={onDispatch}
        onMarkDelivered={vi.fn()}
      />
    );
    expect(screen.queryByText(/Awaiting rider arrival/i)).not.toBeInTheDocument();
    const btn = screen.getByRole('button', { name: /Manual dispatch/i });
    expect(btn).toBeInTheDocument();
    fireEvent.click(btn);
    expect(onDispatch).toHaveBeenCalledWith(order.id);
  });

  it('shows the dispatch proof badge', () => {
    const verified = toOrderRecord(
      createMockOrderRow({
        order_status: 'out_for_delivery',
        rider_id: 'rider-uuid-1234',
        manual_dispatch: false,
        pickup_otp_verified_at: new Date().toISOString(),
      })
    );
    const { unmount } = render(
      <OrderCard
        order={verified}
        updating={false}
        onAccept={baseHandlers.onAccept}
        onFoodReady={baseHandlers.onFoodReady}
        onDispatch={vi.fn()}
        onMarkDelivered={vi.fn()}
      />
    );
    expect(screen.getByText('Rider verified')).toBeInTheDocument();
    unmount();

    const manual = toOrderRecord(
      createMockOrderRow({
        order_status: 'out_for_delivery',
        rider_id: null,
        manual_dispatch: true,
        pickup_otp_verified_at: new Date().toISOString(),
      })
    );
    render(
      <OrderCard
        order={manual}
        updating={false}
        onAccept={baseHandlers.onAccept}
        onFoodReady={baseHandlers.onFoodReady}
        onDispatch={vi.fn()}
        onMarkDelivered={vi.fn()}
      />
    );
    expect(screen.getByText('Manual dispatch')).toBeInTheDocument();
  });

  it('out_for_delivery + unassigned shows enabled Delivered and fires onMarkDelivered', () => {
    const onMarkDelivered = vi.fn();
    const order = toOrderRecord(
      createMockOrderRow({ order_status: 'out_for_delivery', rider_id: null })
    );

    render(
      <OrderCard
        order={order}
        updating={false}
        onAccept={baseHandlers.onAccept}
        onFoodReady={baseHandlers.onFoodReady}
        onDispatch={baseHandlers.onDispatch}
        onMarkDelivered={onMarkDelivered}
      />
    );

    const btn = screen.getByRole('button', { name: /Delivered/i });
    expect(btn).toBeInTheDocument();
    expect(btn).not.toBeDisabled();

    fireEvent.click(btn);
    expect(onMarkDelivered).toHaveBeenCalledWith(order.id);
  });

  it('out_for_delivery + rider shows disabled Delivered (RIDER_SETTLES)', () => {
    const order = toOrderRecord(
      createMockOrderRow({ order_status: 'out_for_delivery', rider_id: 'rider-uuid-1234' })
    );
    render(
      <OrderCard
        order={order}
        updating={false}
        onAccept={baseHandlers.onAccept}
        onFoodReady={baseHandlers.onFoodReady}
        onDispatch={baseHandlers.onDispatch}
        onMarkDelivered={vi.fn()}
      />
    );
    expect(screen.getByRole('button', { name: /Delivered/i })).toBeDisabled();
   expect(screen.getByTitle('Rider completes delivery')).toBeInTheDocument();
  });

  it('rider order keeps Override primary and demotes the disabled Delivered control', () => {
    const order = toOrderRecord(
      createMockOrderRow({ order_status: 'out_for_delivery', rider_id: 'rider-uuid-1234' })
    );
    render(
      <OrderCard
        order={order}
        updating={false}
        {...baseHandlers}
        onMarkDelivered={vi.fn()}
        onConfirmDeliveryOverride={vi.fn()}
      />
    );

    const override = screen.getByRole('button', { name: 'Override', exact: true });
    expect(override).toBeEnabled();
    expect(override).toHaveAccessibleName('Override');
    expect(override.className).toContain('flex-1');
    expect(override.className).toContain('bg-amber-500');
    expect(override.className).toContain('py-2.5');

    const delivered = screen.getByRole('button', { name: 'Delivered', exact: true });
    expect(delivered).toBeDisabled();
    expect(delivered).toHaveAccessibleName('Delivered');
    expect(delivered.className).not.toContain('bg-green-500');
    expect(delivered.className).toContain('bg-white');
    expect(delivered.className).toContain('text-slate-400');
    expect(delivered.className).not.toContain('flex-1');
  });

  it('riderless order keeps Delivered as the enabled primary action', () => {
    const order = toOrderRecord(
      createMockOrderRow({ order_status: 'out_for_delivery', rider_id: null })
    );
    render(
      <OrderCard
        order={order}
        updating={false}
        {...baseHandlers}
        onMarkDelivered={vi.fn()}
      />
    );

    const delivered = screen.getByRole('button', { name: 'Delivered', exact: true });
    expect(delivered).toBeEnabled();
    expect(delivered.className).toContain('bg-green-500');
    expect(delivered.className).toContain('flex-1');
    expect(screen.queryByRole('button', { name: 'Override', exact: true })).not.toBeInTheDocument();
  });

  it('out_for_delivery Delivered is disabled when updating', () => {
    const order = toOrderRecord(
      createMockOrderRow({ order_status: 'out_for_delivery', rider_id: null })
    );
    render(
      <OrderCard
        order={order}
        updating={true}
        onAccept={baseHandlers.onAccept}
        onFoodReady={baseHandlers.onFoodReady}
        onDispatch={baseHandlers.onDispatch}
        onMarkDelivered={vi.fn()}
      />
    );
    expect(screen.getByRole('button', { name: /Delivered/i })).toBeDisabled();
  });

  it('Rapido icon is visible on EVERY card regardless of status or rider', () => {
    for (const status of ['confirmed', 'preparing', 'ready', 'out_for_delivery', 'delivered', 'cancelled'] as const) {
      const order = toOrderRecord(
        createMockOrderRow({ order_status: status, rider_id: 'rider-uuid-1234' })
      );
      const { unmount } = render(
        <OrderCard
          order={order}
          updating={false}
          {...baseHandlers}
          onMarkDelivered={vi.fn()}
        />
      );
      expect(screen.getByRole('button', { name: /Open Rapido WhatsApp tools/i })).toBeInTheDocument();
      unmount();
    }
  });

  it('Rapido icon toggles the WhatsApp panel open and closed', () => {
    const order = toOrderRecord(createMockOrderRow({ order_status: 'ready', rider_id: null }));
    render(
      <OrderCard
        order={order}
        updating={false}
        {...baseHandlers}
        onMarkDelivered={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Open Rapido WhatsApp tools/i }));
    expect(screen.getByText(/Rapido WhatsApp tools/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Msg Customer/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Get Address/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Close Rapido tools/i }));
    expect(screen.queryByText(/Rapido WhatsApp tools/i)).not.toBeInTheDocument();
  });

  it('shows Book Rapido button for preparing/ready unassigned order and calls onBookRapido', () => {
    const onBookRapido = vi.fn();
    const order = toOrderRecord(
      createMockOrderRow({ order_status: 'ready', rider_id: null, rapido_booked_at: null })
    );
    render(
      <OrderCard
        order={order}
        updating={false}
        {...baseHandlers}
        onBookRapido={onBookRapido}
      />
    );
    const btn = screen.getByRole('button', { name: /Book Rapido/i });
    expect(btn).toBeInTheDocument();
    fireEvent.click(btn);
    expect(onBookRapido).toHaveBeenCalledWith(order.id);
  });

  it('shows Booked for Rapido badge and Unbook button when booked, and calls onUnbookRapido', () => {
    const onUnbookRapido = vi.fn();
    const order = toOrderRecord(
      createMockOrderRow({
        order_status: 'ready',
        rider_id: null,
        rapido_booked_at: '2026-09-21T18:00:00Z',
      })
    );
    render(
      <OrderCard
        order={order}
        updating={false}
        {...baseHandlers}
        onUnbookRapido={onUnbookRapido}
      />
    );
    expect(screen.getByText(/Booked for Rapido/i)).toBeInTheDocument();
    const unbookBtn = screen.getByRole('button', { name: /Unbook/i });
    expect(unbookBtn).toBeInTheDocument();
    fireEvent.click(unbookBtn);
    expect(onUnbookRapido).toHaveBeenCalledWith(order.id);
  });

  it('shows OFD timer for out_for_delivery riderless orders', () => {
    const order = toOrderRecord(
      createMockOrderRow({
        order_status: 'out_for_delivery',
        rider_id: null,
        rapido_booked_at: '2026-09-21T18:00:00Z',
        rider_started_at: new Date(Date.now() - 25 * 60000).toISOString(),
      })
    );
    render(
      <OrderCard
        order={order}
        updating={false}
        {...baseHandlers}
      />
    );
    expect(screen.getByText(/Out with Rapido/i)).toBeInTheDocument();
    expect(screen.getByText(/25m elapsed/i)).toBeInTheDocument();
  });

  it('shows Print Bill on ready orders when onPrintBill is provided', () => {
    const order = toOrderRecord(createMockOrderRow({ order_status: 'ready' }));
    render(
      <OrderCard
        order={order}
        updating={false}
        onAccept={vi.fn()}
        onFoodReady={vi.fn()}
        onDispatch={vi.fn()}
        onPrintBill={vi.fn()}
      />
    );
    expect(screen.getByText('Bill')).toBeInTheDocument();
  });

  it('hides Print Bill without the prop', () => {
    const order = toOrderRecord(createMockOrderRow({ order_status: 'ready' }));
    render(
      <OrderCard
        order={order}
        updating={false}
        onAccept={vi.fn()}
        onFoodReady={vi.fn()}
        onDispatch={vi.fn()}
      />
    );
    expect(screen.queryByText('Bill')).not.toBeInTheDocument();
  });

  it('shows Print Bill on out_for_delivery orders too', () => {
    const order = toOrderRecord(createMockOrderRow({ order_status: 'out_for_delivery' }));
    render(
      <OrderCard
        order={order}
        updating={false}
        onAccept={vi.fn()}
        onFoodReady={vi.fn()}
        onDispatch={vi.fn()}
        onPrintBill={vi.fn()}
      />
    );
    expect(screen.getByText('Bill')).toBeInTheDocument();
  });

  it('shows Print KOT on confirmed orders when onPrintKot is provided', () => {
    const order = toOrderRecord(createMockOrderRow({ order_status: 'confirmed' }));
    render(
      <OrderCard
        order={order}
        updating={false}
        onAccept={vi.fn()}
        onFoodReady={vi.fn()}
        onDispatch={vi.fn()}
        onPrintKot={vi.fn()}
      />
    );
    expect(screen.getByText('KOT')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /accept/i })).toBeInTheDocument();
  });

  it('fires onPrintKot with the order id when KOT is clicked', () => {
    const onPrintKot = vi.fn();
    const order = toOrderRecord(createMockOrderRow({ order_status: 'confirmed' }));
    render(
      <OrderCard
        order={order}
        updating={false}
        onAccept={vi.fn()}
        onFoodReady={vi.fn()}
        onDispatch={vi.fn()}
        onPrintKot={onPrintKot}
      />
    );
    fireEvent.click(screen.getByText('KOT'));
    expect(onPrintKot).toHaveBeenCalledWith(order.id);
  });

  it('shows Print KOT on preparing orders when onPrintKot is provided', () => {
    const order = toOrderRecord(createMockOrderRow({ order_status: 'preparing' }));
    render(
      <OrderCard
        order={order}
        updating={false}
        onAccept={vi.fn()}
        onFoodReady={vi.fn()}
        onDispatch={vi.fn()}
        onPrintKot={vi.fn()}
      />
    );
    expect(screen.getByText('KOT')).toBeInTheDocument();
  });

  it('hides Print KOT without the prop', () => {
    const order = toOrderRecord(createMockOrderRow({ order_status: 'confirmed' }));
    render(
      <OrderCard
        order={order}
        updating={false}
        onAccept={vi.fn()}
        onFoodReady={vi.fn()}
        onDispatch={vi.fn()}
      />
    );
    expect(screen.queryByText('KOT')).not.toBeInTheDocument();
  });

  it('does not show Print KOT on ready or out_for_delivery orders', () => {
    const readyOrder = toOrderRecord(createMockOrderRow({ order_status: 'ready' }));
    render(
      <OrderCard
        order={readyOrder}
        updating={false}
        onAccept={vi.fn()}
        onFoodReady={vi.fn()}
        onDispatch={vi.fn()}
        onPrintKot={vi.fn()}
      />
    );
    expect(screen.queryByText('KOT')).not.toBeInTheDocument();

    const deliveredOrder = toOrderRecord(
      createMockOrderRow({ order_status: 'out_for_delivery' })
    );
    render(
      <OrderCard
        order={deliveredOrder}
        updating={false}
        onAccept={vi.fn()}
        onFoodReady={vi.fn()}
        onDispatch={vi.fn()}
        onPrintKot={vi.fn()}
      />
    );
    expect(screen.queryByText('KOT')).not.toBeInTheDocument();
  });

  it('shows Override for out_for_delivery + rider + handler and calls it with the order id', () => {
    const onConfirmDeliveryOverride = vi.fn();
    const order = toOrderRecord(
      createMockOrderRow({ order_status: 'out_for_delivery', rider_id: 'rider-uuid-1234' })
    );
    render(
      <OrderCard
        order={order}
        updating={false}
        {...baseHandlers}
        onMarkDelivered={vi.fn()}
        onConfirmDeliveryOverride={onConfirmDeliveryOverride}
      />
    );
    const btn = screen.getByRole('button', { name: /Override/i });
    expect(btn).toBeInTheDocument();
    expect(btn).not.toBeDisabled();
    fireEvent.click(btn);
    expect(onConfirmDeliveryOverride).toHaveBeenCalledWith(order.id);
    expect(onConfirmDeliveryOverride).toHaveBeenCalledTimes(1);
  });

  it('hides Override when the order has no rider', () => {
    const order = toOrderRecord(
      createMockOrderRow({ order_status: 'out_for_delivery', rider_id: null })
    );
    render(
      <OrderCard
        order={order}
        updating={false}
        {...baseHandlers}
        onMarkDelivered={vi.fn()}
        onConfirmDeliveryOverride={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: /Override/i })).not.toBeInTheDocument();
  });

  it('hides Override when no handler is passed', () => {
    const order = toOrderRecord(
      createMockOrderRow({ order_status: 'out_for_delivery', rider_id: 'rider-uuid-1234' })
    );
    render(
      <OrderCard
        order={order}
        updating={false}
        {...baseHandlers}
        onMarkDelivered={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: /Override/i })).not.toBeInTheDocument();
  });

  it('hides Override outside out_for_delivery even with a rider and handler', () => {
    const order = toOrderRecord(
      createMockOrderRow({ order_status: 'ready', rider_id: 'rider-uuid-1234' })
    );
    render(
      <OrderCard
        order={order}
        updating={false}
        {...baseHandlers}
        onConfirmDeliveryOverride={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: /Override/i })).not.toBeInTheDocument();
  });

  it('shows the Owner override audit badge when delivery_override_reason is set', () => {
    const order = toOrderRecord(
      createMockOrderRow({
        order_status: 'delivered',
        rider_id: 'rider-uuid-1234',
        delivery_override_reason: 'rider stuck at door, GPS stale',
        delivery_override_at: '2026-09-21T18:00:00Z',
        delivery_override_by: 'owner',
      })
    );
    render(
      <OrderCard
        order={order}
        updating={false}
        {...baseHandlers}
        onMarkDelivered={vi.fn()}
      />
    );
    const badge = screen.getByText(/Owner override/i);
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveAttribute('title', 'rider stuck at door, GPS stale');
  });

  it('disables Override while updating', () => {
    const order = toOrderRecord(
      createMockOrderRow({ order_status: 'out_for_delivery', rider_id: 'rider-uuid-1234' })
    );
    render(
      <OrderCard
        order={order}
        updating={true}
        {...baseHandlers}
        onMarkDelivered={vi.fn()}
        onConfirmDeliveryOverride={vi.fn()}
      />
    );
    expect(screen.getByRole('button', { name: /Override/i })).toBeDisabled();
  });

  it('truncates a long override reason in the badge while keeping the full title', () => {
    const reason = 'rider stuck at the apartment door and GPS is stale for a long time';
    expect(reason.length).toBeGreaterThan(60);
    const order = toOrderRecord(
      createMockOrderRow({
        order_status: 'delivered',
        delivery_override_reason: reason,
        delivery_override_by: 'owner',
      })
    );
    render(
      <OrderCard
        order={order}
        updating={false}
        {...baseHandlers}
        onMarkDelivered={vi.fn()}
      />
    );
    const badge = screen.getByText(/Owner override/i);
    expect(badge).toHaveAttribute('title', reason);
    expect(badge.textContent).toContain('…');
    expect(badge.textContent).not.toContain(reason);
  });
});
