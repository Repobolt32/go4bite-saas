import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  recordCustomerArrival: vi.fn(),
  recordCustomerCallAttempt: vi.fn(),
  startCustomerUnavailableWait: vi.fn(),
  uploadCustomerUnavailableEvidence: vi.fn(),
  getRiderCustomerUnavailableEvidenceUrl: vi.fn(),
}));

vi.mock('@/app/actions/riderActions', () => ({
  recordCustomerArrival: mocks.recordCustomerArrival,
  recordCustomerCallAttempt: mocks.recordCustomerCallAttempt,
  startCustomerUnavailableWait: mocks.startCustomerUnavailableWait,
  uploadCustomerUnavailableEvidence: mocks.uploadCustomerUnavailableEvidence,
  getRiderCustomerUnavailableEvidenceUrl: mocks.getRiderCustomerUnavailableEvidenceUrl,
}));

import CustomerUnavailablePanel from '@/components/rider/CustomerUnavailablePanel';

const ORDER = '10000000-0000-0000-0000-000000000001';
const RIDER = '00000000-0000-0000-0000-000000000001';

function renderPanel(props: Partial<React.ComponentProps<typeof CustomerUnavailablePanel>> = {}) {
  return render(
    <CustomerUnavailablePanel
      orderId={ORDER}
      riderId={RIDER}
      sessionToken="tok"
      customerPhone="+919999999999"
      arrivalAt="2027-01-01T09:59:00.000Z"
      attemptCount={0}
      serverNow="2027-01-01T10:05:00.000Z"
      {...props}
    />,
  );
}

describe('#214 CustomerUnavailablePanel', () => {
  beforeEach(() => vi.clearAllMocks());

  it('records arrival when the rider has not arrived yet', async () => {
    mocks.recordCustomerArrival.mockResolvedValue({
      success: true,
      data: { arrivalAt: '2027-01-01T10:00:00.000Z' },
    });
    renderPanel({ arrivalAt: null });
    fireEvent.click(screen.getByTestId(`customer-arrived-btn-${ORDER}`));
    await waitFor(() =>
      expect(screen.getByText('Arrived at customer location')).toBeTruthy(),
    );
    expect(mocks.recordCustomerArrival).toHaveBeenCalledWith('tok', ORDER, RIDER);
  });

  it('taps the customer phone and shows the recorded attempt count', async () => {
    mocks.recordCustomerCallAttempt.mockResolvedValue({
      success: true,
      data: { attemptCount: 1, sequence: 1 },
    });
    renderPanel();
    fireEvent.click(screen.getByTestId(`customer-call-link-${ORDER}`));
    await waitFor(() =>
      expect(screen.getByTestId(`customer-attempt-count-${ORDER}`).textContent).toContain('1'),
    );
    expect(mocks.recordCustomerCallAttempt).toHaveBeenCalledWith('tok', ORDER, RIDER);
  });

  it('requires an attempt before starting the wait, then shows the countdown and queued alert', async () => {
    mocks.startCustomerUnavailableWait.mockResolvedValue({
      success: true,
      data: {
        caseId: 'c1',
        status: 'active',
        outcome: null,
        waitStartedAt: '2027-01-01T10:05:00.000Z',
        waitExpiresAt: '2027-01-01T10:12:00.000Z',
        declaredAt: null,
        resolvedAt: null,
        alertStatus: 'pending',
        alertState: 'queued',
        existing: false,
      },
    });
    renderPanel({ attemptCount: 0, serverNow: null });
    fireEvent.click(screen.getByTestId(`customer-problem-btn-${ORDER}`));
    const blocked = screen.getByTestId(`customer-unavailable-action-btn-${ORDER}`) as HTMLButtonElement;
    expect(blocked.disabled).toBe(true);
    cleanup();
    renderPanel({ attemptCount: 1, serverNow: null });
    fireEvent.click(screen.getByTestId(`customer-problem-btn-${ORDER}`));
    fireEvent.click(screen.getByTestId(`customer-unavailable-action-btn-${ORDER}`));
    await waitFor(() =>
      expect(mocks.startCustomerUnavailableWait).toHaveBeenCalledWith('tok', ORDER, RIDER),
    );
    await waitFor(() =>
      expect(screen.getByTestId(`customer-alert-status-${ORDER}`).textContent).toContain(
        'Restaurant alert queued',
      ),
    );
  });

  it('shows the elapsed state and truthful alert states without claiming a read', () => {
    renderPanel({
      caseSummary: {
        id: 'c1',
        status: 'active',
        outcome: null,
        wait_started_at: '2027-01-01T10:00:00.000Z',
        wait_expires_at: '2027-01-01T10:07:00.000Z',
        declared_at: null,
        resolved_at: null,
        alert_status: 'sent',
        alert_state: 'sent',
        alert_error: null,
        evidence_available: false,
        evidence_purged: false,
        dispute_status: 'none',
      },
      serverNow: '2027-01-01T10:07:30.000Z',
    });
    expect(screen.getByTestId(`customer-wait-countdown-${ORDER}`).textContent).toBe('Wait complete');
    expect(screen.getByTestId(`customer-alert-status-${ORDER}`).textContent).toBe(
      'Restaurant alert sent',
    );
    expect(screen.queryByText(/restaurant read/i)).toBeNull();
  });

  it('shows the refusal copy returned by the action', async () => {
    mocks.recordCustomerCallAttempt.mockResolvedValue({
      success: false,
      error: 'Pickup must be verified first',
    });
    renderPanel();
    fireEvent.click(screen.getByTestId(`customer-call-link-${ORDER}`));
    await waitFor(() =>
      expect(screen.getByTestId(`customer-unavailable-error-${ORDER}`).textContent).toBe(
        'Pickup must be verified first',
      ),
    );
  });

  it('shows the evidence upload control only after the wait elapsed and uploads a screenshot', async () => {
    const elapsedCase = {
      id: 'c1',
      status: 'active',
      outcome: null,
      wait_started_at: '2027-01-01T10:00:00.000Z',
      wait_expires_at: '2027-01-01T10:07:00.000Z',
      declared_at: null,
      resolved_at: null,
      alert_status: 'sent',
      alert_state: 'sent' as const,
      alert_error: null,
      evidence_available: false,
      evidence_purged: false,
      dispute_status: 'none',
    };
    mocks.uploadCustomerUnavailableEvidence.mockResolvedValue({
      success: true,
      data: { caseId: 'c1' },
    });
    renderPanel({
      caseSummary: elapsedCase,
      serverNow: '2027-01-01T10:07:30.000Z',
    });
    const input = screen.getByTestId(`customer-evidence-input-${ORDER}`) as HTMLInputElement;
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], 'call.png', {
      type: 'image/png',
    });
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.click(screen.getByTestId(`customer-evidence-upload-btn-${ORDER}`));
    await waitFor(() =>
      expect(mocks.uploadCustomerUnavailableEvidence).toHaveBeenCalledTimes(1),
    );
    const formData = mocks.uploadCustomerUnavailableEvidence.mock.calls[0][0] as FormData;
    expect(formData.get('sessionToken')).toBe('tok');
    expect(formData.get('orderId')).toBe(ORDER);
    expect(formData.get('riderId')).toBe(RIDER);
    expect(formData.get('file')).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByTestId(`customer-evidence-uploaded-${ORDER}`).textContent).toContain(
        'Evidence uploaded',
      ),
    );
    cleanup();
  });

  it('shows the refusal copy when evidence upload is rejected', async () => {
    const elapsedCase = {
      id: 'c1',
      status: 'active',
      outcome: null,
      wait_started_at: '2027-01-01T10:00:00.000Z',
      wait_expires_at: '2027-01-01T10:07:00.000Z',
      declared_at: null,
      resolved_at: null,
      alert_status: 'sent',
      alert_state: 'sent' as const,
      alert_error: null,
      evidence_available: false,
      evidence_purged: false,
      dispute_status: 'none',
    };
    mocks.uploadCustomerUnavailableEvidence.mockResolvedValue({
      success: false,
      error: 'The 7-minute wait has not elapsed yet',
    });
    renderPanel({
      caseSummary: elapsedCase,
      serverNow: '2027-01-01T10:07:30.000Z',
    });
    const input = screen.getByTestId(`customer-evidence-input-${ORDER}`) as HTMLInputElement;
    const file = new File([new Uint8Array([0xff, 0xd8, 0xff])], 'call.jpg', { type: 'image/jpeg' });
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.click(screen.getByTestId(`customer-evidence-upload-btn-${ORDER}`));
    await waitFor(() =>
      expect(screen.getByTestId(`customer-unavailable-error-${ORDER}`).textContent).toBe(
        'The 7-minute wait has not elapsed yet',
      ),
    );
  });

  it('mints a short-lived evidence link on demand for an uploaded screenshot', async () => {
    mocks.getRiderCustomerUnavailableEvidenceUrl.mockResolvedValue({
      success: true,
      data: { url: 'https://storage.example/signed?expires=60', expiresIn: 60 },
    });
    renderPanel({
      caseSummary: {
        id: 'c1',
        status: 'active',
        outcome: null,
        wait_started_at: '2027-01-01T10:00:00.000Z',
        wait_expires_at: '2027-01-01T10:07:00.000Z',
        declared_at: null,
        resolved_at: null,
        alert_status: 'sent',
        alert_state: 'sent',
        alert_error: null,
        evidence_available: true,
        evidence_purged: false,
        dispute_status: 'none',
      },
      serverNow: '2027-01-01T10:07:30.000Z',
    });
    fireEvent.click(screen.getByTestId(`customer-evidence-view-btn-${ORDER}`));
    await waitFor(() =>
      expect(mocks.getRiderCustomerUnavailableEvidenceUrl).toHaveBeenCalledWith('tok', ORDER),
    );
    await waitFor(() => {
      const link = screen.getByTestId(`customer-evidence-link-${ORDER}`);
      expect(link.getAttribute('href')).toBe('https://storage.example/signed?expires=60');
      expect(link.textContent).toContain('signed link expires in 60s');
    });
  });
});
