import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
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
  calculateETA: vi.fn().mockReturnValue(15),
}));

vi.mock('@/app/actions/trackActions', () => ({
  getRiderLocationForOrder: mocks.mockGetRiderLocationForOrder,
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

const preview = {
  stage: 2 as const,
  refundAmount: 500,
  keptDeliveryFee: 45,
  foodGst: 23.81,
  totalAmount: 545,
};

describe('OrderTracker — Visible Cancel Button (CAN-1..10)', () => {
  beforeEach(() => {
    mocks.mockChannel.mockReturnValue({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  const cancellableStatuses = [
    'created',
    'confirmed',
    'preparing',
    'ready',
    'awaiting_pickup_otp',
    'out_for_delivery',
  ];

  it.each(cancellableStatuses)(
    'CAN-1: renders floating Cancel Order button when status is %s and onCancel provided',
    (status) => {
      render(
        <OrderTracker
          orderId="order-1"
          initialStatus={status}
          orderLat={24.8}
          orderLng={85.02}
          onCancel={vi.fn()}
        />
      );

      const btn = screen.getByTestId('floating-cancel-button');
      expect(btn).toBeInTheDocument();
      expect(btn).toHaveAttribute('aria-label', 'Cancel Order');
    }
  );

  it.each(['delivered', 'cancelled'])(
    'CAN-2: does not render floating button when status is %s',
    (status) => {
      render(
        <OrderTracker
          orderId="order-1"
          initialStatus={status}
          orderLat={24.8}
          orderLng={85.02}
          onCancel={vi.fn()}
        />
      );

      expect(screen.queryByTestId('floating-cancel-button')).not.toBeInTheDocument();
    }
  );

  it('CAN-3: clicking floating button refreshes preview, triggers sheet expansion, and opens confirm panel', () => {
    const onRefreshPreview = vi.fn();
    const onRequestExpandSheet = vi.fn();
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="preparing"
        orderLat={24.8}
        orderLng={85.02}
        onCancel={vi.fn()}
        onRefreshPreview={onRefreshPreview}
        onRequestExpandSheet={onRequestExpandSheet}
        cancelPreview={preview}
      />
    );

    const btn = screen.getByTestId('floating-cancel-button');
    fireEvent.click(btn);

    expect(onRefreshPreview).toHaveBeenCalled();
    expect(onRequestExpandSheet).toHaveBeenCalled();
    expect(screen.getByText(/Are you absolutely sure you want to cancel/i)).toBeInTheDocument();
  });

  it('CAN-4: floating button is hidden when confirmation panel is open', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="preparing"
        orderLat={24.8}
        orderLng={85.02}
        onCancel={vi.fn()}
      />
    );

    const btn = screen.getByTestId('floating-cancel-button');
    expect(btn).toBeInTheDocument();

    fireEvent.click(btn);

    expect(screen.queryByTestId('floating-cancel-button')).not.toBeInTheDocument();
  });

  it('CAN-5: free-window order confirm copy still shows remaining seconds and full-refund wording', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="confirmed"
        orderLat={24.8}
        orderLng={85.02}
        onCancel={vi.fn()}
        createdAt={new Date().toISOString()}
        freeWindowSeconds={30}
      />
    );

    fireEvent.click(screen.getByTestId('floating-cancel-button'));
    expect(screen.getByText(/Are you absolutely sure you want to cancel\? \(\d+s\)/i)).toBeInTheDocument();
    expect(screen.getByText(/provide an optional reason/i)).toBeInTheDocument();
  });

  it('CAN-6: online-paid order shows refund preview; COD order shows no refund amount', () => {
    const { unmount } = render(
      <OrderTracker
        orderId="order-1"
        initialStatus="preparing"
        initialPaymentMethod="online"
        orderLat={24.8}
        orderLng={85.02}
        onCancel={vi.fn()}
        cancelPreview={preview}
      />
    );

    fireEvent.click(screen.getByTestId('floating-cancel-button'));
    expect(screen.getByTestId('cancel-refund-confirm')).toBeInTheDocument();
    expect(screen.getByText(/₹500/)).toBeInTheDocument();

    unmount();

    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="preparing"
        initialPaymentMethod="cod"
        orderLat={24.8}
        orderLng={85.02}
        onCancel={vi.fn()}
        cancelPreview={null}
      />
    );

    fireEvent.click(screen.getByTestId('floating-cancel-button'));
    expect(screen.queryByTestId('cancel-refund-confirm')).not.toBeInTheDocument();
  });

  it('CAN-7: confirming cancellation calls onCancel, and order moves to cancelled state', async () => {
    const onCancel = vi.fn().mockResolvedValue({
      success: true,
      data: { cancellation_stage: 1, cancellation_refund_amount: 500 },
    });

    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="preparing"
        orderLat={24.8}
        orderLng={85.02}
        onCancel={onCancel}
      />
    );

    fireEvent.click(screen.getByTestId('floating-cancel-button'));
    fireEvent.click(screen.getByRole('button', { name: /Yes, Cancel Order/i }));

    await waitFor(() => {
      expect(onCancel).toHaveBeenCalled();
    });

    await waitFor(() => {
      expect(screen.getByText(/ORDER CANCELLED/i)).toBeInTheDocument();
    });
    expect(screen.queryByTestId('floating-cancel-button')).not.toBeInTheDocument();
  });

  it('CAN-8: choosing Keep Order closes the confirmation panel, collapses the sheet, and restores floating button', () => {
    const onRequestCollapseSheet = vi.fn();
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="preparing"
        orderLat={24.8}
        orderLng={85.02}
        onCancel={vi.fn()}
        onRequestCollapseSheet={onRequestCollapseSheet}
      />
    );

    fireEvent.click(screen.getByTestId('floating-cancel-button'));
    expect(screen.queryByTestId('floating-cancel-button')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Keep Order/i }));
    expect(onRequestCollapseSheet).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('floating-cancel-button')).toBeInTheDocument();
    expect(screen.queryByText(/Are you absolutely sure/i)).not.toBeInTheDocument();
  });

  it('CAN-9: button has accessible name Cancel Order, is focusable, and has minimum 44x44px touch target', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="preparing"
        orderLat={24.8}
        orderLng={85.02}
        onCancel={vi.fn()}
      />
    );

    const btn = screen.getByTestId('floating-cancel-button');
    expect(btn).toHaveAttribute('aria-label', 'Cancel Order');
    expect(btn.className).toMatch(/min-h-\[44px\]/);
    expect(btn.className).toMatch(/min-w-\[44px\]/);
    btn.focus();
    expect(document.activeElement).toBe(btn);
  });

  it('CAN-10: inline cancel button inside the sheet continues to work as before', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="preparing"
        orderLat={24.8}
        orderLng={85.02}
        onCancel={vi.fn()}
      />
    );

    const buttons = screen.getAllByRole('button', { name: /^Cancel Order$/i });
    // Both floating button and sheet button are present
    expect(buttons.length).toBe(2);

    // Clicking the sheet button (second one) opens the confirm panel
    fireEvent.click(buttons[1]);
    expect(screen.getByText(/Are you absolutely sure you want to cancel/i)).toBeInTheDocument();
  });
});
