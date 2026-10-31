import React from 'react';
import { render, screen } from '@testing-library/react';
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
    order_status: 'out_for_delivery',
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

describe('OrderCard rider earning chip', () => {
  it('shows the rider earning chip when rider_earning is set', () => {
    const order = toOrderRecord(createMockOrderRow({ rider_earning: 45 }));

    render(
      <OrderCard
        order={order}
        updating={false}
        onAccept={vi.fn()}
        onFoodReady={vi.fn()}
        onDispatch={vi.fn()}
        onMarkDelivered={vi.fn()}
      />
    );

    expect(screen.getByText(/Rider earns ₹45/i)).toBeInTheDocument();
  });

  it('hides the chip when rider_earning is null', () => {
    const order = toOrderRecord(createMockOrderRow({ rider_earning: null }));

    render(
      <OrderCard
        order={order}
        updating={false}
        onAccept={vi.fn()}
        onFoodReady={vi.fn()}
        onDispatch={vi.fn()}
        onMarkDelivered={vi.fn()}
      />
    );

    expect(screen.queryByText(/Rider earns/)).not.toBeInTheDocument();
  });
});
