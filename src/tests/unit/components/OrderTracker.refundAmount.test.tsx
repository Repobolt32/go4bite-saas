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
  calculateETA: vi.fn().mockReturnValue(15),
}));

vi.mock('@/app/actions/trackActions', () => ({
  getRiderLocationForOrder: mocks.mockGetRiderLocationForOrder,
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
  refundAmount: 545,
  keptDeliveryFee: 0,
  foodGst: 23.81,
  cancellationFee: 0,
  totalAmount: 545,
};

describe('OrderTracker — exact cancellation refund amounts', () => {
  beforeEach(() => {
    mocks.mockChannel.mockReturnValue({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('shows the exact refund before the customer opens the confirm panel', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="preparing"
        initialRiderPhone="9876543210"
        initialPaymentMethod="online"
        createdAt={new Date(Date.now() - 10 * 60_000).toISOString()}
        cancelPreview={preview}
        onCancel={vi.fn()}
      />
    );

    expect(screen.getAllByText(/₹545/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/is retained/i)).toBeNull();
  });

  it('shows the refund inside the confirm panel without a retained line when stage-2 fee is 0', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="preparing"
        initialRiderPhone="9876543210"
        initialPaymentMethod="online"
        createdAt={new Date(Date.now() - 10 * 60_000).toISOString()}
        cancelPreview={preview}
        onCancel={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /^Cancel Order$/i }));

    expect(screen.getByText(/Refund if you cancel now/i)).toBeDefined();
    expect(screen.getAllByText(/₹545/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/is retained/i)).toBeNull();
  });

  it('shows how much was refunded after the cancellation succeeds', async () => {
    const onCancel = vi.fn().mockResolvedValue({
      success: true,
      data: { cancellation_stage: 2, cancellation_refund_amount: 545 },
    });

    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="preparing"
        initialRiderPhone="9876543210"
        initialPaymentMethod="online"
        initialPaymentStatus="paid"
        createdAt={new Date(Date.now() - 10 * 60_000).toISOString()}
        cancelPreview={preview}
        onCancel={onCancel}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /^Cancel Order$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Yes, Cancel Order/i }));

    expect(await screen.findByText(/Refund: ₹545/i)).toBeDefined();
  });

  it('shows the stored refund amount for an already-cancelled order after reload', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="cancelled"
        initialCancelledBy="customer"
        initialPaymentMethod="online"
        initialPaymentStatus="refunded"
        initialRefundAmount={500}
        onCancel={vi.fn()}
      />
    );

    expect(screen.getByText(/Refund: ₹500/i)).toBeDefined();
    expect(screen.getByText(/has been refunded/i)).toBeDefined();
  });

  it('shows the stored cancellation fee and refund together after reload', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="cancelled"
        initialCancelledBy="customer"
        initialPaymentMethod="online"
        initialPaymentStatus="refunded"
        initialRefundAmount={500}
        initialCancellationFee={45}
        onCancel={vi.fn()}
      />
    );

    expect(screen.getByTestId('cancelled-cancellation-fee')).toHaveTextContent(
      'Cancellation fee retained: ₹45',
    );
    expect(screen.getByText(/Refund: ₹500/i)).toBeDefined();
  });

  it('confirm panel shows the exact fee deduction and refund, with no GST split', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="preparing"
        initialPaymentMethod="online"
        createdAt={new Date(Date.now() - 10 * 60_000).toISOString()}
        cancelPreview={{
          stage: 1,
          refundAmount: 500,
          keptDeliveryFee: 0,
          foodGst: 23.81,
          cancellationFee: 45,
          totalAmount: 545,
        }}
        onCancel={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /^Cancel Order$/i }));

    const panel = screen.getByTestId('cancel-refund-confirm');
    expect(panel).toHaveTextContent('Refund if you cancel now');
    expect(panel).toHaveTextContent('₹500');
    expect(panel).toHaveTextContent('₹45 cancellation fee is retained');
    expect(panel).not.toHaveTextContent(/GST/i);
  });

  it('shows the fee returned by the cancel call alongside the refund', async () => {
    const onCancel = vi.fn().mockResolvedValue({
      success: true,
      data: {
        cancellation_stage: 1,
        cancellation_fee_amount: 45,
        cancellation_refund_amount: 500,
      },
    });

    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="preparing"
        initialPaymentMethod="online"
        initialPaymentStatus="paid"
        createdAt={new Date(Date.now() - 10 * 60_000).toISOString()}
        cancelPreview={{ ...preview, refundAmount: 500, cancellationFee: 45 }}
        onCancel={onCancel}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /^Cancel Order$/i }));
    fireEvent.click(screen.getByRole('button', { name: /Yes, Cancel Order/i }));

    expect(await screen.findByText(/Refund: ₹500/i)).toBeDefined();
    expect(screen.getByTestId('cancelled-cancellation-fee')).toHaveTextContent(
      'Cancellation fee retained: ₹45',
    );
    // The fee is presented as one GST-inclusive rupee amount.
    expect(screen.queryByText(/GST/i)).toBeNull();
  });

  it('hides all refund copy for a COD order', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="preparing"
        initialPaymentMethod="cod"
        createdAt={new Date(Date.now() - 10 * 60_000).toISOString()}
        cancelPreview={{ ...preview }}
        onCancel={vi.fn()}
      />
    );
    expect(screen.queryByText(/You will get/)).toBeNull();
    expect(screen.queryByText(/Refund:/)).toBeNull();
  });

  it('shows the exact partially-refunded amount while the remainder is queued', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="cancelled"
        initialCancelledBy="customer"
        initialPaymentMethod="online"
        initialPaymentStatus="requires_refund"
        initialRefundAmount={500}
        refundedAmount={117.5}
        onCancel={vi.fn()}
      />
    );
    expect(screen.getByText(/₹117\.50 of ₹500 refunded so far/i)).toBeDefined();
    expect(screen.getByText(/₹117\.50 of ₹500 refunded — the remainder is queued and will retry/i)).toBeDefined();
  });

  it('stage-3 preview lists the retained fees and never mentions gateway charges', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="out_for_delivery"
        initialPaymentMethod="online"
        orderLat={24.8}
        orderLng={85.02}
        onCancel={vi.fn()}
        cancelPreview={{
          stage: 3,
          refundAmount: 455,
          keptDeliveryFee: 45,
          foodGst: 23.81,
          cancellationFee: 45,
          totalAmount: 545,
        }}
      />
    );
    expect(screen.getByText(/₹45 cancellation fee and ₹45 delivery fee are retained/i)).toBeInTheDocument();
    expect(screen.queryByText(/payment gateway charges/i)).not.toBeInTheDocument();
  });

  it('stage-2 preview with a configured fee mentions only the cancellation fee', () => {
    render(
      <OrderTracker
        orderId="order-1"
        initialStatus="preparing"
        initialPaymentMethod="online"
        orderLat={24.8}
        orderLng={85.02}
        onCancel={vi.fn()}
        cancelPreview={{
          stage: 2,
          refundAmount: 500,
          keptDeliveryFee: 0,
          foodGst: 23.81,
          cancellationFee: 45,
          totalAmount: 545,
        }}
      />
    );
    expect(screen.getByText(/₹45 cancellation fee is retained/i)).toBeInTheDocument();
  });
});
