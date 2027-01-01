import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import OrderTracker from '@/components/OrderTracker';

const mocks = vi.hoisted(() => ({
  mockChannel: vi.fn(),
  mockRemoveChannel: vi.fn(),
  mockGetRiderLocationForOrder: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/supabase', () => ({
  supabase: { channel: mocks.mockChannel, removeChannel: mocks.mockRemoveChannel },
}));

vi.mock('@/lib/distance', () => ({
  calculateETA: vi.fn().mockReturnValue(12),
}));

vi.mock('@/app/actions/trackActions', () => ({
  getRiderLocationForOrder: mocks.mockGetRiderLocationForOrder,
}));

vi.mock('../../../../config/restaurant', () => ({
  restaurant: { name: 'Resto', phone: '+919999988888' },
}));

vi.mock('@/components/LiveRiderMap', () => ({
  default: () => <div data-testid="live-rider-map" />,
}));

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }: React.HTMLProps<HTMLDivElement>) => <div {...props}>{children}</div>,
    button: ({ children, ...props }: React.HTMLProps<HTMLButtonElement>) => <button {...props}>{children}</button>,
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

describe('OrderTracker — Ticket 10 tracking layouts & cancel sheet', () => {
  beforeEach(() => {
    mocks.mockChannel.mockReturnValue({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('never renders a negative progress height when status is created', () => {
    const { container } = render(
      <OrderTracker orderId="order-1" initialStatus="created" disableInternalPolling />,
    );
    const bar = container.querySelector('[data-testid="tracker-progress-fill"]') as HTMLElement | null;
    expect(bar).toBeInTheDocument();
    expect(bar?.style.height).not.toContain('-');
  });

  it('renders post-assignment Ready layout without 5-row Cooking stepper', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="ready"
        initialRiderPhone="9876543210"
        riderName="Ravi K."
        orderLat={24.8}
        orderLng={85.02}
        onCancel={vi.fn()}
        disableInternalPolling
      />,
    );

    expect(screen.getByText('Ravi K.')).toBeInTheDocument();
    expect(screen.getByText(/Assigned to your order/i)).toBeInTheDocument();
    expect(screen.getByTestId('compact-stage-progress')).toBeInTheDocument();
    expect(screen.queryByTestId('tracker-step-preparing')).not.toBeInTheDocument();
    expect(screen.getByText(/Your code appears here when the rider picks up your order/i)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Cancel Order/i }).length).toBeGreaterThan(0);
    expect(screen.getByText(/Call Restaurant/i)).toBeInTheDocument();
  });

  it('renders Out-for-Delivery layout with 4 individual digit boxes and compact Need to cancel card', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="out_for_delivery"
        initialRiderPhone="9876543210"
        riderName="Ravi K."
        initialDeliveryCode="4821"
        etaMinutesProp={8}
        orderLat={24.8}
        orderLng={85.02}
        onCancel={vi.fn()}
        disableInternalPolling
      />,
    );

    expect(screen.getByText('Ravi K.')).toBeInTheDocument();
    expect(screen.getByText(/Rider is arriving shortly/i)).toBeInTheDocument();
    expect(screen.queryByTestId('tracker-step-preparing')).not.toBeInTheDocument();

    const codeWrap = screen.getByTestId('delivery-handover-code-value');
    expect(codeWrap.textContent).toBe('4821');
    expect(codeWrap.querySelectorAll('[data-testid^="delivery-code-digit-"]').length).toBe(4);

    expect(screen.getByText(/Need to cancel\?/i)).toBeInTheDocument();
    expect(screen.getByText(/food GST is refunded/i)).toBeInTheDocument();
  });

  it('opens the itemised cancel confirmation sheet with green refund card and never shows GST retained', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="out_for_delivery"
        initialPaymentMethod="online"
        initialRiderPhone="9876543210"
        riderName="Ravi K."
        orderLat={24.8}
        orderLng={85.02}
        onCancel={vi.fn()}
        disableInternalPolling
        cancelPreview={{
          stage: 3,
          refundAmount: 567,
          keptDeliveryFee: 45,
          foodGst: 27,
          cancellationFee: 0,
          totalAmount: 612,
          itemsSubtotal: 540,
          discountAmount: 0,
          deliveryFee: 45,
          taxEnabled: true,
          taxRate: 5,
        }}
      />,
    );

    fireEvent.click(screen.getByTestId('floating-cancel-button'));

    expect(screen.getByText(/Cancel this order\?/i)).toBeInTheDocument();
    expect(screen.getByText(/Refund if you cancel now/i)).toBeInTheDocument();
    const confirmBox = screen.getByTestId('cancel-refund-confirm');
    expect(confirmBox).toHaveTextContent(/Sub Total/i);
    expect(confirmBox).toHaveTextContent(/GST \(5%\)/i);
    expect(confirmBox).toHaveTextContent(/Delivery fee/i);
    expect(confirmBox).toHaveTextContent(/Order total/i);
    expect(confirmBox).toHaveTextContent(/Delivery fee retained/i);
    expect(confirmBox).toHaveTextContent(/Refund to you/i);
    expect(confirmBox).not.toHaveTextContent(/GST retained/i);
    expect(screen.getByRole('button', { name: /Keep Order/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Yes, Cancel Order/i })).toBeInTheDocument();
  });
});
