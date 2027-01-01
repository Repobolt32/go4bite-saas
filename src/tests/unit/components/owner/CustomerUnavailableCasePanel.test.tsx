import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  getReview: vi.fn(),
  openDispute: vi.fn(),
  closeDispute: vi.fn(),
}));

vi.mock('@/app/actions/customerUnavailableOwnerActions', () => ({
  getCustomerUnavailableCaseReview: mocks.getReview,
  openCustomerUnavailableDispute: mocks.openDispute,
  closeCustomerUnavailableDispute: mocks.closeDispute,
}));

import CustomerUnavailableCasePanel from '@/components/owner/CustomerUnavailableCasePanel';
import type { CustomerUnavailableCaseReview } from '@/lib/customerUnavailable';

const ORDER = '10000000-0000-0000-0000-000000000001';
const CASE = '40000000-0000-4000-8000-000000000004';

function review(overrides: Partial<CustomerUnavailableCaseReview> = {}): CustomerUnavailableCaseReview {
  return {
    orderId: ORDER,
    caseId: CASE,
    status: 'declared',
    outcome: 'customer_unavailable',
    waitStartedAt: '2027-01-01T10:02:00.000Z',
    waitExpiresAt: '2027-01-01T10:09:00.000Z',
    declaredAt: '2027-01-01T10:10:00.000Z',
    resolvedAt: '2027-01-01T10:11:00.000Z',
    disputeStatus: 'none',
    disputeOpenedAt: null,
    disputeClosedAt: null,
    attempts: [
      { sequence: 1, attempted_at: '2027-01-01T10:01:00.000Z' },
      { sequence: 2, attempted_at: '2027-01-01T10:02:00.000Z' },
    ],
    alert: {
      status: 'sent',
      attempts: 1,
      sent_at: '2027-01-01T10:05:05.000Z',
      provider_message_id: 'wamid.1',
      last_error: null,
      state: 'sent',
    },
    evidence: {
      available: true,
      purged: false,
      purged_at: null,
      uploaded_at: '2027-01-01T10:09:30.000Z',
      content_type: 'image/png',
      size: 1234,
      signed_url: 'https://storage.example/signed?expires=60',
      signed_url_expires_in: 60,
    },
    timeline: [
      { key: 'wait_started', label: 'Wait started', at: '2027-01-01T10:02:00.000Z' },
      { key: 'wait_expired', label: 'Wait elapsed', at: '2027-01-01T10:09:00.000Z' },
      { key: 'declared', label: 'Declared customer unavailable', at: '2027-01-01T10:10:00.000Z' },
      { key: 'resolved', label: 'Order cancelled — case resolved', at: '2027-01-01T10:11:00.000Z' },
    ],
    financial: {
      totalAmount: 200,
      deliveryFee: 20,
      refundAmount: 150,
      paymentMethod: 'razorpay',
      paymentStatus: 'refunded',
      refundStatus: 'refunded',
      refundedAmount: 150,
      cancellationStage: 3,
      riderEarning: 40,
      riderBasePay: 40,
      riderReturnPay: 0,
      riderPeakPay: 0,
      returnStatus: 'pending',
      returnLegEarning: 30,
      returnCreatedAt: '2027-01-01T10:12:00.000Z',
    },
    ...overrides,
  };
}

describe('#216 CustomerUnavailableCasePanel', () => {
  afterEach(() => cleanup());
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getReview.mockResolvedValue({ success: true, data: review() });
  });

  it('renders status, timeline, call attempts, wait boundaries, alert, evidence, financials and dispute controls', async () => {
    render(<CustomerUnavailableCasePanel orderId={ORDER} />);
    expect(await screen.findByTestId('customer-unavailable-case-panel')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('cu-case-status')).toBeInTheDocument());
    expect(mocks.getReview).toHaveBeenCalledWith(ORDER);
    expect(screen.getByTestId('cu-case-status').textContent).toBe('declared · customer_unavailable');
    expect(screen.getByTestId('cu-timeline-wait_started')).toBeInTheDocument();
    expect(screen.getByTestId('cu-timeline-wait_expired')).toBeInTheDocument();
    expect(screen.getByTestId('cu-timeline-declared')).toBeInTheDocument();
    expect(screen.getByTestId('cu-timeline-resolved')).toBeInTheDocument();
    expect(screen.getByTestId('cu-attempt-count').textContent).toBe('2');
    expect(screen.getAllByText(/Attempt [12]/)).toHaveLength(2);
    expect(screen.getByTestId('cu-wait-start').textContent).not.toBe('—');
    expect(screen.getByTestId('cu-wait-expires').textContent).not.toBe('—');
    expect(screen.getByTestId('cu-declared-at').textContent).not.toBe('—');
    expect(screen.getByTestId('cu-resolved-at').textContent).not.toBe('—');
    expect(screen.getByTestId('cu-alert-status').textContent).toBe('Sent');
    const link = screen.getByTestId('cu-evidence-link');
    expect(link.getAttribute('href')).toBe('https://storage.example/signed?expires=60');
    expect(link.textContent).toContain('signed link expires in 60s');
    expect(screen.getByTestId('cu-total-amount').textContent).toBe('₹200');
    expect(screen.getByTestId('cu-refund-amount').textContent).toBe('₹150');
    expect(screen.getByTestId('cu-payment-status').textContent).toBe(
      'razorpay · refunded · refund refunded',
    );
    expect(screen.getByTestId('cu-rider-payout').textContent).toBe('₹40 (₹40 / ₹0 / ₹0)');
    expect(screen.getByTestId('cu-return-outcome').textContent).toBe('pending · return pay ₹30');
    expect(screen.getByTestId('cu-dispute-status').textContent).toBe('none');
    expect(screen.getByTestId('cu-dispute-open-btn')).toBeInTheDocument();
  });

  it('shows queued and not-sent alert states and purged/no-evidence states', async () => {
    mocks.getReview.mockResolvedValue({
      success: true,
      data: review({
        alert: {
          status: 'pending',
          attempts: 3,
          sent_at: null,
          provider_message_id: null,
          last_error: null,
          state: 'queued',
        },
        evidence: {
          available: false,
          purged: false,
          purged_at: null,
          uploaded_at: null,
          content_type: null,
          size: null,
          signed_url: null,
          signed_url_expires_in: null,
        },
      }),
    });
    render(<CustomerUnavailableCasePanel orderId={ORDER} />);
    await waitFor(() =>
      expect(screen.getByTestId('cu-alert-status').textContent).toBe('Queued (attempts: 3)'),
    );
    expect(screen.getByTestId('cu-evidence-none').textContent).toBe('No evidence uploaded');

    cleanup();
    mocks.getReview.mockResolvedValue({
      success: true,
      data: review({
        alert: {
          status: 'failed',
          attempts: 4,
          sent_at: null,
          provider_message_id: null,
          last_error: 'template rejected',
          state: 'not_sent',
        },
        evidence: {
          available: false,
          purged: true,
          purged_at: '2027-01-08T10:11:00.000Z',
          uploaded_at: '2027-01-01T10:09:30.000Z',
          content_type: 'image/png',
          size: 1234,
          signed_url: null,
          signed_url_expires_in: null,
        },
      }),
    });
    render(<CustomerUnavailableCasePanel orderId={ORDER} />);
    await waitFor(() =>
      expect(screen.getByTestId('cu-alert-status').textContent).toBe(
        'Not sent — template rejected',
      ),
    );
    expect(screen.getByTestId('cu-evidence-purged').textContent).toContain('Evidence purged on');
  });

  it('opens and closes a dispute and updates the rendered state', async () => {
    mocks.openDispute.mockResolvedValue({
      success: true,
      data: {
        disputeStatus: 'open',
        disputeOpenedAt: '2027-01-03T10:00:00.000Z',
        disputeClosedAt: null,
      },
    });
    mocks.closeDispute.mockResolvedValue({
      success: true,
      data: {
        disputeStatus: 'closed',
        disputeOpenedAt: '2027-01-03T10:00:00.000Z',
        disputeClosedAt: '2027-01-04T10:00:00.000Z',
      },
    });
    render(<CustomerUnavailableCasePanel orderId={ORDER} />);
    await waitFor(() => expect(screen.getByTestId('cu-dispute-open-btn')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('cu-dispute-open-btn'));
    await waitFor(() => expect(mocks.openDispute).toHaveBeenCalledWith(ORDER));
    await waitFor(() => expect(screen.getByTestId('cu-dispute-status').textContent).toBe('open'));
    expect(screen.getByTestId('cu-dispute-close-btn')).toBeInTheDocument();
    expect(screen.getByText(/Opened:/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('cu-dispute-close-btn'));
    await waitFor(() => expect(mocks.closeDispute).toHaveBeenCalledWith(ORDER));
    await waitFor(() => expect(screen.getByTestId('cu-dispute-status').textContent).toBe('closed'));
    expect(screen.getByText(/Closed:/)).toBeInTheDocument();
  });

  it('surfaces a dispute action refusal and keeps the prior state', async () => {
    mocks.openDispute.mockResolvedValue({
      success: false,
      error: 'No open dispute to close',
    });
    render(<CustomerUnavailableCasePanel orderId={ORDER} />);
    await waitFor(() => expect(screen.getByTestId('cu-dispute-open-btn')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('cu-dispute-open-btn'));
    await waitFor(() =>
      expect(screen.getByTestId('cu-dispute-error').textContent).toBe(
        'No open dispute to close',
      ),
    );
    expect(screen.getByTestId('cu-dispute-status').textContent).toBe('none');
  });

  it('shows a friendly error when the case cannot be loaded', async () => {
    mocks.getReview.mockResolvedValue({
      success: false,
      error: 'No customer-unavailable case for this order',
    });
    render(<CustomerUnavailableCasePanel orderId={ORDER} />);
    await waitFor(() =>
      expect(screen.getByTestId('customer-unavailable-case-panel').textContent).toBe(
        'No customer-unavailable case for this order',
      ),
    );
  });
});
