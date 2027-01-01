import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import CancelledOrderCard, {
  formatRefundFooter,
  getCancelledSourceLabel,
  getRefundFooterTokens,
} from '@/components/owner/CancelledOrderCard';
import { makeCancelledOrder, makeCancelledReturn } from '../../helpers/ownerOrderFixtures';

vi.mock('@/components/owner/ReturnControl', () => ({
  default: (props: {
    orderId: string;
    maxPenalty: number;
    returnCreatedAt: string | null;
    codeSlot?: React.ReactNode;
    onDone?: () => void;
  }) => (
    <div
      data-testid="mock-return-control"
      data-order-id={props.orderId}
      data-max-penalty={props.maxPenalty}
      data-return-created-at={props.returnCreatedAt ?? ''}
    >
      {props.codeSlot}
      <button type="button" data-testid="mock-return-done" onClick={() => props.onDone?.()}>
        done
      </button>
    </div>
  ),
}));

vi.mock('@/components/owner/ReturnOtpPanel', () => ({
  default: () => <div data-testid="mock-otp-panel" />,
}));

vi.mock('@/components/owner/CustomerUnavailableCasePanel', () => ({
  default: (props: { orderId: string }) => (
    <div data-testid="mock-cu-panel" data-order-id={props.orderId} />
  ),
}));

afterEach(() => {
  cleanup();
});

describe('cancelled source labels and refund tokens', () => {
  it('maps every cancellation source with owner as Restaurant cancelled', () => {
    expect(getCancelledSourceLabel('customer')).toBe('Customer cancelled');
    expect(getCancelledSourceLabel('customer_unreachable')).toBe('Customer unreachable');
    expect(getCancelledSourceLabel('owner')).toBe('Restaurant cancelled');
    expect(getCancelledSourceLabel('admin')).toBe('Admin cancelled');
    expect(getCancelledSourceLabel('auto')).toBe('Auto-cancelled (timeout)');
    expect(getCancelledSourceLabel(null)).toBe('Cancelled');
    expect(getCancelledSourceLabel('unknown')).toBe('Cancelled');
  });

  it('derives refund tokens for every payment/refund state', () => {
    expect(getRefundFooterTokens({ payment_method: 'cod', payment_status: 'pending', refund_status: null, refunded_amount: 0, cancellation_refund_amount: 100 })).toEqual({
      refund: 'NO REFUND',
      state: 'COD',
      amount: null,
      method: null,
    });
    expect(getRefundFooterTokens({ payment_method: 'razorpay', payment_status: 'refunded', refund_status: null, refunded_amount: 150, cancellation_refund_amount: 200 })).toEqual({
      refund: 'REFUND',
      state: 'SUCCEEDED',
      amount: 150,
      method: 'Paid online',
    });
    expect(getRefundFooterTokens({ payment_method: 'razorpay', payment_status: 'refunded', refund_status: null, refunded_amount: 0, cancellation_refund_amount: 200 })).toMatchObject({
      state: 'SUCCEEDED',
      amount: 200,
    });
    expect(getRefundFooterTokens({ payment_method: 'razorpay', payment_status: 'paid', refund_status: 'failed', refunded_amount: 0, cancellation_refund_amount: 200 })).toMatchObject({
      refund: 'REFUND',
      state: 'FAILED',
      amount: 200,
      method: 'Paid online',
    });
    expect(getRefundFooterTokens({ payment_method: 'razorpay', payment_status: 'refund_processing', refund_status: null, refunded_amount: 0, cancellation_refund_amount: 200 })).toMatchObject({
      state: 'PROCESSING',
      amount: 200,
    });
    expect(getRefundFooterTokens({ payment_method: 'razorpay', payment_status: 'paid', refund_status: null, refunded_amount: 0, cancellation_refund_amount: 200 })).toMatchObject({
      refund: 'REFUND',
      state: 'QUEUED',
      amount: 200,
      method: 'Paid online',
    });
    expect(getRefundFooterTokens({ payment_method: 'razorpay', payment_status: 'pending', refund_status: null, refunded_amount: 0, cancellation_refund_amount: 0 })).toEqual({
      refund: 'NO REFUND',
      state: 'NOT CAPTURED',
      amount: null,
      method: null,
    });
    // Uncancelled capture never happened: a stored entitlement stays NOT CAPTURED.
    expect(getRefundFooterTokens({ payment_method: 'razorpay', payment_status: 'pending', refund_status: null, refunded_amount: 0, cancellation_refund_amount: 100 })).toEqual({
      refund: 'NO REFUND',
      state: 'NOT CAPTURED',
      amount: null,
      method: null,
    });
    expect(getRefundFooterTokens({ payment_method: 'razorpay', payment_status: 'failed', refund_status: null, refunded_amount: 0, cancellation_refund_amount: 100 })).toEqual({
      refund: 'NO REFUND',
      state: 'NOT CAPTURED',
      amount: null,
      method: null,
    });
    expect(getRefundFooterTokens({ payment_method: 'razorpay', payment_status: 'failed', refund_status: null, refunded_amount: 0, cancellation_refund_amount: 0 })).toMatchObject({
      state: 'NOT CAPTURED',
    });
    expect(getRefundFooterTokens({ payment_method: 'razorpay', payment_status: 'authorized', refund_status: null, refunded_amount: 0, cancellation_refund_amount: 0 })).toEqual({
      refund: 'NO REFUND',
      state: 'NONE DUE',
      amount: null,
      method: 'Paid online',
    });
  });

  it('formats compact refund footer strings for the All Orders table', () => {
    expect(formatRefundFooter({ payment_method: 'cod', payment_status: 'pending', refund_status: null, refunded_amount: 0, cancellation_refund_amount: 0 })).toBe('NO REFUND DUE (COD)');
    expect(formatRefundFooter({ payment_method: 'razorpay', payment_status: 'refunded', refund_status: null, refunded_amount: 50, cancellation_refund_amount: 50 })).toBe('REFUNDED (₹50) • Paid online');
    expect(formatRefundFooter({ payment_method: 'razorpay', payment_status: 'paid', refund_status: 'failed', refunded_amount: 0, cancellation_refund_amount: 50 })).toBe('REFUND FAILED (₹50) • Paid online');
    expect(formatRefundFooter({ payment_method: 'razorpay', payment_status: 'refund_processing', refund_status: null, refunded_amount: 0, cancellation_refund_amount: 50 })).toBe('REFUND PROCESSING (₹50) • Paid online');
    expect(formatRefundFooter({ payment_method: 'razorpay', payment_status: 'paid', refund_status: null, refunded_amount: 0, cancellation_refund_amount: 50 })).toBe('REFUND QUEUED (₹50) • Paid online');
    expect(formatRefundFooter({ payment_method: 'razorpay', payment_status: 'pending', refund_status: null, refunded_amount: 0, cancellation_refund_amount: 0 })).toBe('NO REFUND DUE • Online payment not captured');
    expect(formatRefundFooter({ payment_method: 'razorpay', payment_status: 'pending', refund_status: null, refunded_amount: 0, cancellation_refund_amount: 100 })).toBe('NO REFUND DUE • Online payment not captured');
    expect(formatRefundFooter({ payment_method: 'razorpay', payment_status: 'authorized', refund_status: null, refunded_amount: 0, cancellation_refund_amount: 0 })).toBe('NO REFUND DUE • Paid online');
  });
});

describe('CancelledOrderCard', () => {
  it('renders a settled cancelled order (case 2) with details, source and refund footer', () => {
    const order = makeCancelledOrder({
      cancelled_by: 'owner',
      cancel_reason: 'Kitchen closed',
      payment_status: 'refunded',
      refunded_amount: 100,
      items: [
        { id: 'i1', name: 'Paneer', quantity: 2, price: 80 },
        { id: 'i2', name: 'Naan', quantity: 1 },
      ],
    });
    const { container } = render(<CancelledOrderCard order={order} />);

    const card = screen.getByTestId('cancelled-order-card');
    expect(card.getAttribute('data-case')).toBe('2');
    expect(card.getAttribute('data-order-id')).toBe(order.id);
    expect(card.getAttribute('data-friendly-id')).toBe('ORD-0001');
    expect(card.getAttribute('data-highlighted')).toBe('false');
    expect(screen.getByTestId('cancelled-status-pill').textContent).toBe('CANCELLED');
    expect(container.textContent).toContain('#ORD-0001');
    expect(container.textContent).toContain('Riya • 9876543210');
    expect(container.textContent).toContain('12 Main Road');
    expect(container.textContent).toContain('2x Paneer');
    expect(container.textContent).toContain('₹160');
    expect(container.textContent).toContain('1x Naan');
    expect(container.textContent).toContain('Source: Restaurant cancelled');
    expect(container.textContent).toContain('Reason: Kitchen closed');
    expect(screen.getByTestId('cancelled-refund-label').textContent).toBe('REFUND');
    expect(screen.getByTestId('cancelled-refund-state').textContent).toBe('SUCCEEDED');
    expect(screen.getByTestId('cancelled-refund-amount').textContent).toContain('₹100');
    expect(screen.getByTestId('cancelled-refund-method').textContent).toContain('Paid online');
    expect(screen.queryByTestId('mock-return-control')).toBeNull();
    expect(screen.queryByTestId('cancelled-rider-status')).toBeNull();
  });

  it('marks a highlighted card and shows the default reason when none was given', () => {
    const order = makeCancelledOrder({ cancelled_by: null, cancel_reason: '   ' });
    render(<CancelledOrderCard order={order} highlighted />);
    const card = screen.getByTestId('cancelled-order-card');
    expect(card.getAttribute('data-highlighted')).toBe('true');
    expect(card.className).toContain('ring-2');
    expect(screen.getByTestId('cancelled-refund-state').textContent).toBe('QUEUED');
    expect(screen.getByTestId('cancelled-refund-label').textContent).toBe('REFUND');
    expect(card.textContent).toContain('Source: Cancelled');
    expect(card.textContent).toContain('Reason: No reason provided');
  });

  it('collapses and reopens order details and cancel source sections', () => {
    const order = makeCancelledOrder({ items: [{ id: 'i1', name: 'Paneer', quantity: 1, price: 50 }] });
    const { container } = render(<CancelledOrderCard order={order} />);

    fireEvent.click(screen.getByText('Order details'));
    expect(screen.queryByText('1x Paneer')).toBeNull();
    fireEvent.click(screen.getByText('Order details'));
    expect(screen.getByText('1x Paneer')).toBeTruthy();

    fireEvent.click(screen.getByText(/Cancel Source & Reason/));
    expect(container.textContent).not.toContain('Source: Customer cancelled');
    fireEvent.click(screen.getByText(/Cancel Source & Reason/));
    expect(container.textContent).toContain('Source: Customer cancelled');
  });

  it('renders the pending-return case (case 1) with rider status, ReturnControl and Return Code slot', () => {
    const onReturnResolved = vi.fn();
    const order = makeCancelledOrder({
      rider_id: 'r1',
      rider_phone: '9111111111',
      riders: { name: 'Ravi', phone: '9000000000' },
      cancellation_refund_amount: 350,
    });
    const ret = makeCancelledReturn({ created_at: '2027-01-01T09:01:00.000Z' });
    render(<CancelledOrderCard order={order} returnRow={ret} onReturnResolved={onReturnResolved} />);

    const card = screen.getByTestId('cancelled-order-card');
    expect(card.getAttribute('data-case')).toBe('1');
    expect(screen.getByTestId('cancelled-status-pill').textContent).toBe('RETURN PENDING');
    expect(screen.getByTestId('cancelled-rider-status').textContent).toContain('Ravi (9000000000)');
    expect(screen.getByTestId('cancelled-rider-status').textContent).toContain('Returning items');

    const control = screen.getByTestId('mock-return-control');
    expect(control.getAttribute('data-order-id')).toBe(order.id);
    expect(control.getAttribute('data-max-penalty')).toBe('350');
    expect(control.getAttribute('data-return-created-at')).toBe('2027-01-01T09:01:00.000Z');
    expect(screen.getByTestId('mock-otp-panel')).toBeTruthy();

    fireEvent.click(screen.getByTestId('mock-return-done'));
    expect(onReturnResolved).toHaveBeenCalledTimes(1);
  });

  it('falls back to rider_phone then a dash when no rider record exists', () => {
    const order = makeCancelledOrder({ rider_phone: '9222222222', cancellation_refund_amount: 0 });
    const { rerender } = render(
      <CancelledOrderCard order={order} returnRow={makeCancelledReturn()} />,
    );
    expect(screen.getByTestId('cancelled-rider-status').textContent).toContain('Rider (9222222222)');

    rerender(
      <CancelledOrderCard
        order={makeCancelledOrder({ rider_phone: null, cancellation_refund_amount: 0 })}
        returnRow={makeCancelledReturn()}
      />,
    );
    expect(screen.getByTestId('cancelled-rider-status').textContent).toContain('Rider (—)');
  });

  it('treats a non-pending return as case 2 (no return controls)', () => {
    const order = makeCancelledOrder();
    render(
      <CancelledOrderCard
        order={order}
        returnRow={makeCancelledReturn({ status: 'returned' })}
      />,
    );
    expect(screen.getByTestId('cancelled-order-card').getAttribute('data-case')).toBe('2');
    expect(screen.queryByTestId('mock-return-control')).toBeNull();
  });

  it('shows COD as NO REFUND : COD without amount or method', () => {
    const order = makeCancelledOrder({
      payment_method: 'cod',
      payment_status: 'pending',
      refund_status: null,
      cancellation_refund_amount: 0,
    });
    render(<CancelledOrderCard order={order} />);
    expect(screen.getByTestId('cancelled-refund-label').textContent).toBe('NO REFUND');
    expect(screen.getByTestId('cancelled-refund-state').textContent).toBe('COD');
    expect(screen.queryByTestId('cancelled-refund-amount')).toBeNull();
    expect(screen.queryByTestId('cancelled-refund-method')).toBeNull();
  });

  it('mounts the customer-unavailable case panel only for customer_unreachable cancellations', () => {
    const unreachable = makeCancelledOrder({
      cancelled_by: 'customer_unreachable',
      cancel_reason: 'customer_unavailable',
    });
    render(<CancelledOrderCard order={unreachable} />);
    const panel = screen.getByTestId('mock-cu-panel');
    expect(panel.getAttribute('data-order-id')).toBe(unreachable.id);
    cleanup();

    render(<CancelledOrderCard order={makeCancelledOrder({ cancelled_by: 'owner' })} />);
    expect(screen.queryByTestId('mock-cu-panel')).toBeNull();
  });
});
