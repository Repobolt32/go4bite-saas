import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import type { OrderRecord } from '@/types/orders';

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({ push: vi.fn() }),
}));

vi.mock('@/app/actions/orderActions', () => ({
  updateRefundStatus: vi.fn(() => Promise.resolve({ success: true, data: { refund_status: 'pending' } })),
}));

vi.mock('@/app/actions/ownerActions', () => ({
  confirmFoodReturn: vi.fn(() => Promise.resolve({ success: true })),
  forceCloseReturn: vi.fn(() => Promise.resolve({ success: true })),
}));

import CancelledOrdersClient from '@/components/admin/CancelledOrdersClient';

function makeCancelledOrder(overrides: Partial<OrderRecord> & { id: string }): OrderRecord {
  return {
    friendly_id: `GO-${overrides.id.slice(0, 4)}`,
    order_status: 'cancelled',
    total_amount: 300,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    items: [{ id: 'i1', name: 'Biryani', quantity: 1 }],
    customer_name: 'Cancel User',
    customer_phone: '9000000000',
    delivery_address: 'Cancel Addr',
    lat: 24.8,
    lng: 85.0,
    rider_id: null,
    rider_phone: null,
    batch_id: null,
    distance_km: 2,
    duration_seconds: 600,
    prep_deadline: null,
    rider_accepted_at: null,
    food_ready_at: null,
    rider_started_at: null,
    delivered_at: null,
    rapido_booked_at: null,
    refund_status: 'pending',
    payment_status: 'paid',
    payment_method: 'online',
    refunded_amount: null,
    cancellation_refund_amount: 250,
    cancellation_stage: 3,
    cancel_reason: 'test',
    customer_help_message: null,
    cancelled_by: 'customer',
    deleted_at: null,
    restaurant_id: null,
    ...overrides,
  } as unknown as OrderRecord;
}

describe('CancelledOrdersClient — return controls (plan Step 4)', () => {
  const orderId = 'dddddddd-dddd-4ddd-dddd-dddddddddddd';

  it('with pending return and no handed_back_at, shows Awaiting rider handback + Confirm button', () => {
    const order = makeCancelledOrder({ id: orderId });
    const returnMap = { [orderId]: { status: 'pending', handed_back_at: null } };

    render(<CancelledOrdersClient initialOrders={[order]} returnMap={returnMap} />);

    expect(screen.getByText('Awaiting rider handback')).toBeInTheDocument();
    expect(screen.getByText('Confirm food returned')).toBeInTheDocument();
    expect(screen.queryByText('Handed back — pending inspection')).not.toBeInTheDocument();
  });

  it('with pending return and handed_back_at set, shows Handed back — pending inspection', () => {
    const order = makeCancelledOrder({ id: orderId });
    const returnMap = { [orderId]: { status: 'pending', handed_back_at: new Date().toISOString() } };

    render(<CancelledOrdersClient initialOrders={[order]} returnMap={returnMap} />);

    expect(screen.getByText('Handed back — pending inspection')).toBeInTheDocument();
    expect(screen.getByText('Confirm food returned')).toBeInTheDocument();
  });

  it('without a pending entry, renders no return badge or Confirm button', () => {
    const order = makeCancelledOrder({ id: orderId });

    render(<CancelledOrdersClient initialOrders={[order]} returnMap={{}} />);

    expect(screen.queryByText('Awaiting rider handback')).not.toBeInTheDocument();
    expect(screen.queryByText('Handed back — pending inspection')).not.toBeInTheDocument();
    // ReturnControl's "Rider returning order" header must also be absent
    expect(screen.queryByText('Rider returning order')).not.toBeInTheDocument();
  });

  it('with non-pending status, renders no return controls', () => {
    const order = makeCancelledOrder({ id: orderId });
    const returnMap = { [orderId]: { status: 'returned', handed_back_at: new Date().toISOString() } };

    render(<CancelledOrdersClient initialOrders={[order]} returnMap={returnMap} />);

    expect(screen.queryByText('Awaiting rider handback')).not.toBeInTheDocument();
    expect(screen.queryByText('Handed back — pending inspection')).not.toBeInTheDocument();
    expect(screen.queryByText('Rider returning order')).not.toBeInTheDocument();
  });
});
