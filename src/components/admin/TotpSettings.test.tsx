import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  getTotpStatus: vi.fn(),
  startTotpEnrollment: vi.fn(),
  confirmTotpEnrollment: vi.fn(),
  disableTotp: vi.fn(),
  regenerateRecoveryCodes: vi.fn(),
}));

vi.mock('@/app/actions/totpActions', () => ({
  getTotpStatus: mocks.getTotpStatus,
  startTotpEnrollment: mocks.startTotpEnrollment,
  confirmTotpEnrollment: mocks.confirmTotpEnrollment,
  disableTotp: mocks.disableTotp,
  regenerateRecoveryCodes: mocks.regenerateRecoveryCodes,
}));

import TotpSettings from '@/components/admin/TotpSettings';

describe('TotpSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(navigator, {
      clipboard: {
        writeText: vi.fn().mockResolvedValue(undefined),
      },
    });
  });

  it('renders disabled state with enable button when 2FA is disabled', async () => {
    mocks.getTotpStatus.mockResolvedValue({
      success: true,
      data: { enabled: false, confirmedAt: null },
    });

    render(<TotpSettings />);

    await waitFor(() => {
      expect(screen.getByText('Two-Factor Authentication (2FA)')).toBeInTheDocument();
    });

    expect(screen.getByText('Disabled')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /enable 2fa/i })).toBeInTheDocument();
  });

  it('runs the full enrollment wizard flow from password to recovery codes', async () => {
    mocks.getTotpStatus.mockResolvedValueOnce({
      success: true,
      data: { enabled: false, confirmedAt: null },
    });
    mocks.startTotpEnrollment.mockResolvedValue({
      success: true,
      data: {
        secret: 'JBSWY3DPEHPK3PXP',
        uri: 'otpauth://totp/Resto:owner?secret=JBSWY3DPEHPK3PXP',
      },
    });
    const mockRecoveryCodes = [
      'AAAA-1111-2222-3333',
      'BBBB-1111-2222-3333',
      'CCCC-1111-2222-3333',
      'DDDD-1111-2222-3333',
      'EEEE-1111-2222-3333',
      'FFFF-1111-2222-3333',
      'GGGG-1111-2222-3333',
      'HHHH-1111-2222-3333',
    ];
    mocks.confirmTotpEnrollment.mockResolvedValue({
      success: true,
      data: { recoveryCodes: mockRecoveryCodes },
    });

    render(<TotpSettings />);

    // Wait for disabled state
    const enableBtn = await screen.findByRole('button', { name: /enable 2fa/i });
    fireEvent.click(enableBtn);

    // Step 1: Password entry
    expect(screen.getByText(/Step 1: Confirm Your Password/i)).toBeInTheDocument();
    const pwInput = screen.getByPlaceholderText('••••••••');
    fireEvent.change(pwInput, { target: { value: 'secretPass123' } });

    const continueBtn = screen.getByRole('button', { name: /continue/i });
    fireEvent.click(continueBtn);

    await waitFor(() => {
      expect(mocks.startTotpEnrollment).toHaveBeenCalledWith('secretPass123');
    });

    // Step 2: Display secret and URI
    await waitFor(() => {
      expect(screen.getByText(/Step 2: Add Account to Authenticator App/i)).toBeInTheDocument();
    });
    expect(screen.getByDisplayValue('JBSWY3DPEHPK3PXP')).toBeInTheDocument();
    expect(screen.getByDisplayValue('otpauth://totp/Resto:owner?secret=JBSWY3DPEHPK3PXP')).toBeInTheDocument();

    // Copy secret test
    const copySecretBtn = screen.getByRole('button', { name: /copy secret/i });
    fireEvent.click(copySecretBtn);
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('JBSWY3DPEHPK3PXP');

    const nextBtn = screen.getByRole('button', { name: /next: verify code/i });
    fireEvent.click(nextBtn);

    // Step 3: Enter code
    await waitFor(() => {
      expect(screen.getByText(/Step 3: Enter Authenticator Code/i)).toBeInTheDocument();
    });
    const codeInput = screen.getByPlaceholderText('123456');
    fireEvent.change(codeInput, { target: { value: '654321' } });

    const verifyBtn = screen.getByRole('button', { name: /verify & enable/i });
    fireEvent.click(verifyBtn);

    await waitFor(() => {
      expect(mocks.confirmTotpEnrollment).toHaveBeenCalledWith('secretPass123', '654321');
    });

    // Step 4: Displays recovery codes
    await waitFor(() => {
      expect(screen.getByText(/Step 4: Save Your Recovery Codes/i)).toBeInTheDocument();
    });
    expect(screen.getByText('AAAA-1111-2222-3333')).toBeInTheDocument();
    expect(screen.getByText('HHHH-1111-2222-3333')).toBeInTheDocument();

    // Test copy all recovery codes
    const copyAllBtn = screen.getByRole('button', { name: /copy all codes/i });
    fireEvent.click(copyAllBtn);
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(mockRecoveryCodes.join('\n'));

    // Finish wizard
    mocks.getTotpStatus.mockResolvedValueOnce({
      success: true,
      data: { enabled: true, confirmedAt: '2026-11-27T10:00:00.000Z' },
    });
    const finishBtn = screen.getByRole('button', { name: /i have saved my recovery codes/i });
    fireEvent.click(finishBtn);

    await waitFor(() => {
      expect(screen.getByText('Two-Factor Authentication is Enabled')).toBeInTheDocument();
    });
  });

  it('renders enabled state with disable and regenerate buttons', async () => {
    mocks.getTotpStatus.mockResolvedValue({
      success: true,
      data: { enabled: true, confirmedAt: '2026-11-20T12:00:00.000Z' },
    });

    render(<TotpSettings />);

    await waitFor(() => {
      expect(screen.getByText('Two-Factor Authentication is Enabled')).toBeInTheDocument();
    });

    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /regenerate recovery codes/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /disable 2fa/i })).toBeInTheDocument();
  });

  it('allows regenerating recovery codes from enabled state', async () => {
    mocks.getTotpStatus.mockResolvedValue({
      success: true,
      data: { enabled: true, confirmedAt: '2026-11-20T12:00:00.000Z' },
    });
    mocks.regenerateRecoveryCodes.mockResolvedValue({
      success: true,
      data: {
        recoveryCodes: [
          'NEW1-1111-2222-3333',
          'NEW2-1111-2222-3333',
          'NEW3-1111-2222-3333',
          'NEW4-1111-2222-3333',
          'NEW5-1111-2222-3333',
          'NEW6-1111-2222-3333',
          'NEW7-1111-2222-3333',
          'NEW8-1111-2222-3333',
        ],
      },
    });

    render(<TotpSettings />);

    const regenBtn = await screen.findByRole('button', { name: /regenerate recovery codes/i });
    fireEvent.click(regenBtn);

    const pwInput = screen.getByPlaceholderText('••••••••');
    const codeInput = screen.getByPlaceholderText('123456');

    fireEvent.change(pwInput, { target: { value: 'myPassword' } });
    fireEvent.change(codeInput, { target: { value: '112233' } });

    const submitBtn = screen.getByRole('button', { name: /generate new codes/i });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(mocks.regenerateRecoveryCodes).toHaveBeenCalledWith('myPassword', '112233');
    });

    await waitFor(() => {
      expect(screen.getByText('New Recovery Codes Generated')).toBeInTheDocument();
    });
    expect(screen.getByText('NEW1-1111-2222-3333')).toBeInTheDocument();

    const doneBtn = screen.getByRole('button', { name: /done/i });
    fireEvent.click(doneBtn);

    expect(screen.queryByText('New Recovery Codes Generated')).not.toBeInTheDocument();
  });

  it('allows disabling 2FA from enabled state', async () => {
    mocks.getTotpStatus.mockResolvedValueOnce({
      success: true,
      data: { enabled: true, confirmedAt: '2026-11-20T12:00:00.000Z' },
    });
    mocks.disableTotp.mockResolvedValue({
      success: true,
    });
    mocks.getTotpStatus.mockResolvedValueOnce({
      success: true,
      data: { enabled: false, confirmedAt: null },
    });

    render(<TotpSettings />);

    const disableBtn = await screen.findByRole('button', { name: /disable 2fa/i });
    fireEvent.click(disableBtn);

    const pwInput = screen.getByPlaceholderText('••••••••');
    const codeInput = screen.getByPlaceholderText(/123456 or xxxx/i);

    fireEvent.change(pwInput, { target: { value: 'myPassword' } });
    fireEvent.change(codeInput, { target: { value: '998877' } });

    const confirmDisableBtn = screen.getByRole('button', { name: /disable 2fa/i });
    fireEvent.click(confirmDisableBtn);

    await waitFor(() => {
      expect(mocks.disableTotp).toHaveBeenCalledWith('myPassword', '998877');
    });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /enable 2fa/i })).toBeInTheDocument();
    });
  });
});
