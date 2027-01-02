import { render, screen, waitFor, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  getCase: vi.fn(),
}));

vi.mock('@/app/actions/riderActions', () => ({
  getRiderCustomerUnavailableCase: mocks.getCase,
}));

import RiderCustomerUnavailableCaseCard from '@/components/rider/RiderCustomerUnavailableCaseCard';

const ORDER = '10000000-0000-0000-0000-000000000001';

function makeCase(overrides: Record<string, unknown> = {}) {
  return {
    orderId: ORDER,
    caseId: '40000000-0000-4000-8000-000000000004',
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
    ...overrides,
  };
}

describe('#216 RiderCustomerUnavailableCaseCard', () => {
  afterEach(() => cleanup());
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCase.mockResolvedValue({ success: true, data: makeCase() });
  });

  it('renders the rider view status, attempts, alert and signed evidence link', async () => {
    render(<RiderCustomerUnavailableCaseCard orderId={ORDER} sessionToken="tok" />);
    await waitFor(() => expect(screen.getByTestId(`rider-cu-case-${ORDER}`)).toBeInTheDocument());
    expect(mocks.getCase).toHaveBeenCalledWith('tok', ORDER);
    expect(screen.getByTestId(`rider-cu-status-${ORDER}`).textContent).toBe(
      'declared · customer_unavailable',
    );
    expect(screen.getByTestId(`rider-cu-attempts-${ORDER}`).textContent).toBe('2');
    expect(screen.getByTestId(`rider-cu-alert-${ORDER}`).textContent).toBe('Sent');
    const link = screen.getByTestId(`rider-cu-evidence-link-${ORDER}`);
    expect(link.getAttribute('href')).toBe('https://storage.example/signed?expires=60');
    expect(link.textContent).toContain('signed link expires in 60s');
  });

  it('shows queued/not-sent alerts, purged evidence and no-evidence states', async () => {
    mocks.getCase.mockResolvedValue({
      success: true,
      data: makeCase({
        alert: {
          status: 'pending',
          attempts: 2,
          sent_at: null,
          provider_message_id: null,
          last_error: null,
          state: 'queued',
        },
        evidence: {
          available: false,
          purged: true,
          purged_at: '2027-01-08T10:11:00.000Z',
          uploaded_at: null,
          content_type: null,
          size: null,
          signed_url: null,
          signed_url_expires_in: null,
        },
      }),
    });
    render(<RiderCustomerUnavailableCaseCard orderId={ORDER} sessionToken="tok" />);
    await waitFor(() =>
      expect(screen.getByTestId(`rider-cu-alert-${ORDER}`).textContent).toBe(
        'Queued (attempts: 2)',
      ),
    );
    expect(screen.getByTestId(`rider-cu-evidence-purged-${ORDER}`).textContent).toContain(
      'Evidence purged',
    );

    cleanup();
    mocks.getCase.mockResolvedValue({
      success: true,
      data: makeCase({
        alert: {
          status: 'failed',
          attempts: 1,
          sent_at: null,
          provider_message_id: null,
          last_error: 'bad template',
          state: 'not_sent',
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
    render(<RiderCustomerUnavailableCaseCard orderId={ORDER} sessionToken="tok" />);
    await waitFor(() =>
      expect(screen.getByTestId(`rider-cu-alert-${ORDER}`).textContent).toBe(
        'Not sent — bad template',
      ),
    );
    expect(screen.getByTestId(`rider-cu-evidence-none-${ORDER}`).textContent).toContain(
      'No evidence uploaded',
    );
  });

  it('renders nothing when the case cannot be loaded', async () => {
    mocks.getCase.mockResolvedValue({ success: false, error: 'Not authorized' });
    const { container } = render(
      <RiderCustomerUnavailableCaseCard orderId={ORDER} sessionToken="tok" />,
    );
    await waitFor(() => expect(mocks.getCase).toHaveBeenCalled());
    expect(container.firstChild).toBeNull();
  });
});
