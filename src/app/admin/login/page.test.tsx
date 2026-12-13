import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  login: vi.fn(),
  verifyAdminSecondFactor: vi.fn(),
  getPublicLicenseState: vi.fn(),
  push: vi.fn(),
}));

vi.mock('@/app/actions/authActions', () => ({
  login: mocks.login,
}));

vi.mock('@/app/actions/totpActions', () => ({
  verifyAdminSecondFactor: mocks.verifyAdminSecondFactor,
}));

vi.mock('@/app/actions/licenseActions', () => ({
  getPublicLicenseState: mocks.getPublicLicenseState,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push }),
  usePathname: () => '/spice-garden/admin/login',
}));

import AdminLoginPage from '@/app/admin/login/page';

describe('AdminLoginPage Two-Step TOTP Flow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getPublicLicenseState.mockResolvedValue({ locked: false, renewalPriceINR: null });
  });

  it('renders 2FA input with autoComplete="one-time-code" when login returns requiresTotp', async () => {
    mocks.login.mockResolvedValue({
      success: true,
      data: {
        requiresTotp: true,
        challengeToken: 'test-challenge-token-123',
      },
    });

    render(<AdminLoginPage />);

    const emailInput = await screen.findByLabelText(/^email$/i);
    fireEvent.change(emailInput, { target: { value: 'owner@example.test' } });
    const passwordInput = screen.getByLabelText(/^password$/i);
    fireEvent.change(passwordInput, { target: { value: 'mypassword' } });

    const submitBtn = screen.getByRole('button', { name: /unlock dashboard/i });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(mocks.login).toHaveBeenCalledWith('owner@example.test', 'mypassword');
    });

    // Expect 2FA screen
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /two-factor authentication/i })).toBeInTheDocument();
    });

    const totpInput = screen.getByLabelText(/authentication code/i);
    expect(totpInput).toBeInTheDocument();
    expect(totpInput).toHaveAttribute('name', 'totp');
    expect(totpInput).toHaveAttribute('autoComplete', 'one-time-code');
    expect(totpInput).toHaveAttribute('inputMode', 'numeric');
    expect(totpInput).toHaveAttribute('maxLength', '6');
    expect(totpInput).toHaveAttribute('placeholder', '123456');

    expect(screen.getByRole('button', { name: /verify & enter/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /use a recovery code instead/i })).toBeInTheDocument();
  });

  it('toggles between TOTP and recovery code views', async () => {
    mocks.login.mockResolvedValue({
      success: true,
      data: {
        requiresTotp: true,
        challengeToken: 'test-challenge-token-123',
      },
    });

    render(<AdminLoginPage />);

    const emailInput = await screen.findByLabelText(/^email$/i);
    fireEvent.change(emailInput, { target: { value: 'owner@example.test' } });
    const passwordInput = screen.getByLabelText(/^password$/i);
    fireEvent.change(passwordInput, { target: { value: 'mypassword' } });
    fireEvent.click(screen.getByRole('button', { name: /unlock dashboard/i }));

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: /two-factor authentication/i })).toBeInTheDocument();
    });

    // Toggle to Recovery Code
    const recoveryToggle = screen.getByRole('button', { name: /use a recovery code instead/i });
    fireEvent.click(recoveryToggle);

    expect(screen.getByRole('heading', { name: /recovery code/i })).toBeInTheDocument();
    const recoveryInput = screen.getByLabelText(/single-use recovery code/i);
    expect(recoveryInput).toBeInTheDocument();
    expect(recoveryInput).toHaveAttribute('name', 'recoveryCode');
    expect(recoveryInput).toHaveAttribute('autoComplete', 'off');
    expect(recoveryInput).toHaveAttribute('placeholder', 'XXXX-XXXX-XXXX-XXXX');

    expect(screen.getByRole('button', { name: /verify recovery code/i })).toBeInTheDocument();

    // Toggle back to authenticator app
    const totpToggle = screen.getByRole('button', { name: /use authenticator app instead/i });
    fireEvent.click(totpToggle);

    expect(screen.getByRole('heading', { name: /two-factor authentication/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/authentication code/i)).toHaveAttribute('autoComplete', 'one-time-code');
  });

  it('pushes /admin/orders on successful 2FA verification', async () => {
    mocks.login.mockResolvedValue({
      success: true,
      data: {
        requiresTotp: true,
        challengeToken: 'test-challenge-token-123',
      },
    });
    mocks.verifyAdminSecondFactor.mockResolvedValue({
      success: true,
    });

    render(<AdminLoginPage />);

    const emailInput = await screen.findByLabelText(/^email$/i);
    fireEvent.change(emailInput, { target: { value: 'owner@example.test' } });
    const passwordInput = screen.getByLabelText(/^password$/i);
    fireEvent.change(passwordInput, { target: { value: 'mypassword' } });
    fireEvent.click(screen.getByRole('button', { name: /unlock dashboard/i }));

    const totpInput = await screen.findByLabelText(/authentication code/i);
    fireEvent.change(totpInput, { target: { value: '123456' } });

    const verifyBtn = screen.getByRole('button', { name: /verify & enter/i });
    fireEvent.click(verifyBtn);

    await waitFor(() => {
      expect(mocks.verifyAdminSecondFactor).toHaveBeenCalledWith('test-challenge-token-123', '123456');
      expect(mocks.push).toHaveBeenCalledWith('/spice-garden/admin/orders');
    });
  });

  it('shows error message on failed 2FA verification', async () => {
    mocks.login.mockResolvedValue({
      success: true,
      data: {
        requiresTotp: true,
        challengeToken: 'test-challenge-token-123',
      },
    });
    mocks.verifyAdminSecondFactor.mockResolvedValue({
      success: false,
      error: 'Invalid authentication code',
    });

    render(<AdminLoginPage />);

    const emailInput = await screen.findByLabelText(/^email$/i);
    fireEvent.change(emailInput, { target: { value: 'owner@example.test' } });
    const passwordInput = screen.getByLabelText(/^password$/i);
    fireEvent.change(passwordInput, { target: { value: 'mypassword' } });
    fireEvent.click(screen.getByRole('button', { name: /unlock dashboard/i }));

    const totpInput = await screen.findByLabelText(/authentication code/i);
    fireEvent.change(totpInput, { target: { value: '999999' } });

    const verifyBtn = screen.getByRole('button', { name: /verify & enter/i });
    fireEvent.click(verifyBtn);

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Invalid authentication code');
    });
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it('allows restarting login flow with Back to Login button', async () => {
    mocks.login.mockResolvedValue({
      success: true,
      data: {
        requiresTotp: true,
        challengeToken: 'test-challenge-token-123',
      },
    });

    render(<AdminLoginPage />);

    const emailInput = await screen.findByLabelText(/^email$/i);
    fireEvent.change(emailInput, { target: { value: 'owner@example.test' } });
    const passwordInput = screen.getByLabelText(/^password$/i);
    fireEvent.change(passwordInput, { target: { value: 'mypassword' } });
    fireEvent.click(screen.getByRole('button', { name: /unlock dashboard/i }));

    await screen.findByRole('heading', { name: /two-factor authentication/i });

    const backBtn = screen.getByRole('button', { name: /back to login/i });
    fireEvent.click(backBtn);

    await waitFor(() => {
      expect(screen.getByLabelText(/^password$/i)).toBeInTheDocument();
    });
    expect(screen.queryByLabelText(/authentication code/i)).not.toBeInTheDocument();
  });
});
