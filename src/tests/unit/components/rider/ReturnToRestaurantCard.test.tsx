import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockVerify = vi.fn();

vi.mock('@/app/actions/returnOtpActions', () => ({
  verifyReturnHandbackOtp: (...args: unknown[]) => mockVerify(...args),
}));

const mockGetCase = vi.fn();
vi.mock('@/app/actions/riderActions', () => ({
  getRiderCustomerUnavailableCase: (...args: unknown[]) => mockGetCase(...args),
}));

vi.mock('@/lib/navigation', () => ({
  buildGoogleMapsDirUrl: () => 'https://www.google.com/maps/dir/?api=1&destination=1,1&travelmode=driving',
}));

import ReturnToRestaurantCard from '@/components/rider/ReturnToRestaurantCard';

const ORDER_ID = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const SESSION_TOKEN = 'sess-tok-123';

function renderCard(props: Partial<React.ComponentProps<typeof ReturnToRestaurantCard>> = {}) {
  return render(
    <ReturnToRestaurantCard
      orderId={ORDER_ID}
      restoLat={12.97}
      restoLng={77.59}
      sessionToken={SESSION_TOKEN}
      {...props}
    />,
  );
}

describe('ReturnToRestaurantCard — handback OTP entry (R-2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders nav link + 6-digit input + Verify handback button', () => {
    renderCard();
    expect(screen.getByTestId(`return-nav-${ORDER_ID}`)).toBeInTheDocument();
    const input = screen.getByTestId(`return-otp-input-${ORDER_ID}`) as HTMLInputElement;
    expect(input).toBeInTheDocument();
    expect(screen.getByTestId(`return-otp-submit-${ORDER_ID}`)).toBeInTheDocument();
    expect(screen.getByText('Verify handback')).toBeInTheDocument();
  });

  it('wrong-code error surfaces and does not show done state', async () => {
    mockVerify.mockResolvedValue({ success: false, error: 'Wrong code — check with the restaurant' });
    renderCard();
    const input = screen.getByTestId(`return-otp-input-${ORDER_ID}`) as HTMLInputElement;
    const btn = screen.getByTestId(`return-otp-submit-${ORDER_ID}`);
    fireEvent.change(input, { target: { value: '999999' } });
    fireEvent.click(btn);
    await waitFor(() => expect(mockVerify).toHaveBeenCalledWith(SESSION_TOKEN, ORDER_ID, '999999'));
    expect(await screen.findByText('Wrong code — check with the restaurant')).toBeInTheDocument();
    expect(screen.queryByText('Handback recorded — waiting for restaurant confirmation')).not.toBeInTheDocument();
  });

  it('success shows Handback recorded state and calls onVerified', async () => {
    mockVerify.mockResolvedValue({ success: true });
    const onVerified = vi.fn();
    renderCard({ onVerified });
    const input = screen.getByTestId(`return-otp-input-${ORDER_ID}`) as HTMLInputElement;
    const btn = screen.getByTestId(`return-otp-submit-${ORDER_ID}`);
    fireEvent.change(input, { target: { value: '654321' } });
    fireEvent.click(btn);
    await waitFor(() => expect(mockVerify).toHaveBeenCalledWith(SESSION_TOKEN, ORDER_ID, '654321'));
    expect(await screen.findByText('Handback recorded — waiting for restaurant confirmation')).toBeInTheDocument();
    expect(onVerified).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId(`return-otp-input-${ORDER_ID}`)).not.toBeInTheDocument();
  });

  it('calls verifyReturnHandbackOtp with trimmed code and surfaces network error', async () => {
    mockVerify.mockRejectedValue(new Error('network down'));
    renderCard();
    const input = screen.getByTestId(`return-otp-input-${ORDER_ID}`) as HTMLInputElement;
    const btn = screen.getByTestId(`return-otp-submit-${ORDER_ID}`);
    fireEvent.change(input, { target: { value: ' 123456 ' } });
    fireEvent.click(btn);
    await waitFor(() => expect(mockVerify).toHaveBeenCalledWith(SESSION_TOKEN, ORDER_ID, '123456'));
    expect(await screen.findByText('Network error — try again')).toBeInTheDocument();
  });

  it('mounts the rider customer-unavailable case review for customer_unreachable returns', async () => {
    mockGetCase.mockResolvedValue({
      success: true,
      data: {
        orderId: ORDER_ID,
        caseId: 'c1',
        status: 'declared',
        outcome: 'customer_unavailable',
        waitStartedAt: '2027-01-01T10:02:00.000Z',
        waitExpiresAt: '2027-01-01T10:09:00.000Z',
        declaredAt: '2027-01-01T10:10:00.000Z',
        resolvedAt: '2027-01-01T10:11:00.000Z',
        disputeStatus: 'none',
        disputeOpenedAt: null,
        disputeClosedAt: null,
        attempts: [],
        alert: {
          status: 'sent',
          attempts: 1,
          sent_at: null,
          provider_message_id: null,
          last_error: null,
          state: 'sent',
        },
        evidence: {
          available: true,
          purged: false,
          purged_at: null,
          uploaded_at: null,
          content_type: 'image/png',
          size: 100,
          signed_url: 'https://storage.example/signed',
          signed_url_expires_in: 60,
        },
      },
    });
    renderCard({ cancelledBy: 'customer_unreachable' });
    const card = await screen.findByTestId(`rider-cu-case-${ORDER_ID}`);
    expect(card).toBeInTheDocument();
    expect(mockGetCase).toHaveBeenCalledWith(SESSION_TOKEN, ORDER_ID);
    expect(await screen.findByTestId(`rider-cu-evidence-link-${ORDER_ID}`)).toHaveAttribute(
      'href',
      'https://storage.example/signed',
    );
  });
});
