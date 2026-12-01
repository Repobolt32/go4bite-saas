import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const mockLogin = vi.fn();
const mockVerifyAdminSecondFactor = vi.fn();
const mockGetPublicLicenseState = vi.fn();
const mockLoginRider = vi.fn();
const mockGetRiderSession = vi.fn();
const mockHideRiderSplash = vi.fn();
const mockChangePassword = vi.fn();
const mockPush = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
    prefetch: vi.fn(),
    replace: vi.fn(),
  }),
}));

vi.mock('@/app/actions/authActions', () => ({
  login: (...args: unknown[]) => mockLogin(...args),
  changePassword: (...args: unknown[]) => mockChangePassword(...args),
}));

vi.mock('@/app/actions/totpActions', () => ({
  verifyAdminSecondFactor: (...args: unknown[]) => mockVerifyAdminSecondFactor(...args),
}));

vi.mock('@/app/actions/licenseActions', () => ({
  getPublicLicenseState: (...args: unknown[]) => mockGetPublicLicenseState(...args),
}));

vi.mock('@/app/actions/riderActions', () => ({
  loginRider: (...args: unknown[]) => mockLoginRider(...args),
  getRiderSession: (...args: unknown[]) => mockGetRiderSession(...args),
}));

vi.mock('@/lib/capacitorSplash', () => ({
  hideRiderSplash: (...args: unknown[]) => mockHideRiderSplash(...args),
}));

vi.mock('@/lib/logger', () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
  },
}));

import AdminLoginPage from '@/app/admin/login/page';
import RiderLoginPage from '@/app/rider/login/page';
import ChangePasswordForm from '@/components/admin/ChangePasswordForm';

describe('Login & Change Password Autocomplete and Accessible Labels (VC-3.4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('AdminLoginPage', () => {
    it('renders password field, hidden username input, and preserved UI elements', async () => {
      mockGetPublicLicenseState.mockResolvedValue({ locked: false, renewalPriceINR: null });
      render(<AdminLoginPage />);

      await waitFor(() => {
        expect(screen.getByLabelText(/security password/i)).toBeInTheDocument();
      });

      const passwordInput = screen.getByLabelText(/security password/i);
      expect(passwordInput).toHaveAttribute('name', 'password');
      expect(passwordInput).toHaveAttribute('autoComplete', 'current-password');
      expect(passwordInput).toHaveAttribute('id', 'admin-password');
      expect(passwordInput).toHaveAttribute('placeholder', '••••••••');

      const label = screen.getByText(/security password/i);
      expect(label).toHaveAttribute('for', 'admin-password');

      // Visually hidden username input for password managers
      const usernameInput = document.querySelector('input[name="username"]');
      expect(usernameInput).toBeInTheDocument();
      expect(usernameInput).toHaveAttribute('name', 'username');
      expect(usernameInput).toHaveAttribute('autoComplete', 'username');
      expect(usernameInput).toHaveValue('owner');
      expect(usernameInput).toHaveAttribute('readonly');
      expect(usernameInput).toHaveAttribute('tabIndex', '-1');
      expect(usernameInput).toHaveAttribute('aria-hidden', 'true');
      expect(usernameInput).toHaveClass('sr-only');
      expect(usernameInput).not.toHaveStyle({ display: 'none' });
      expect(window.getComputedStyle(usernameInput!).display).not.toBe('none');

      // Preserved button text
      expect(screen.getByRole('button', { name: /unlock dashboard/i })).toBeInTheDocument();
    });

    it('renders 2FA TOTP input with autocomplete and accessible label', async () => {
      mockGetPublicLicenseState.mockResolvedValue({ locked: false, renewalPriceINR: null });
      mockLogin.mockResolvedValue({
        success: true,
        data: { requiresTotp: true, challengeToken: 'test-challenge-token' },
      });

      render(<AdminLoginPage />);

      await waitFor(() => {
        expect(screen.getByLabelText(/security password/i)).toBeInTheDocument();
      });

      fireEvent.change(screen.getByLabelText(/security password/i), {
        target: { value: 'admin-password-123' },
      });
      fireEvent.click(screen.getByRole('button', { name: /unlock dashboard/i }));

      await waitFor(() => {
        expect(screen.getByLabelText(/authentication code/i)).toBeInTheDocument();
      });

      const totpInput = screen.getByLabelText(/authentication code/i);
      expect(totpInput).toHaveAttribute('name', 'totp');
      expect(totpInput).toHaveAttribute('autoComplete', 'one-time-code');
      expect(totpInput).toHaveAttribute('inputMode', 'numeric');
      expect(totpInput).toHaveAttribute('maxLength', '6');
      expect(totpInput).toHaveAttribute('id', 'totp-code');
      expect(totpInput).toHaveAttribute('placeholder', '123456');

      const totpLabel = screen.getByText(/authentication code/i);
      expect(totpLabel).toHaveAttribute('for', 'totp-code');

      expect(screen.getByRole('button', { name: /verify & enter/i })).toBeInTheDocument();
    });

    it('renders recovery code input with autocomplete off and accessible label', async () => {
      mockGetPublicLicenseState.mockResolvedValue({ locked: false, renewalPriceINR: null });
      mockLogin.mockResolvedValue({
        success: true,
        data: { requiresTotp: true, challengeToken: 'test-challenge-token' },
      });

      render(<AdminLoginPage />);

      await waitFor(() => {
        expect(screen.getByLabelText(/security password/i)).toBeInTheDocument();
      });

      fireEvent.change(screen.getByLabelText(/security password/i), {
        target: { value: 'admin-password-123' },
      });
      fireEvent.click(screen.getByRole('button', { name: /unlock dashboard/i }));

      await waitFor(() => {
        expect(screen.getByLabelText(/authentication code/i)).toBeInTheDocument();
      });

      // Switch to recovery code mode
      fireEvent.click(screen.getByRole('button', { name: /use a recovery code instead/i }));

      await waitFor(() => {
        expect(screen.getByLabelText(/single-use recovery code/i)).toBeInTheDocument();
      });

      const recoveryInput = screen.getByLabelText(/^single-use recovery code$/i);
      expect(recoveryInput).toHaveAttribute('name', 'recoveryCode');
      expect(recoveryInput).toHaveAttribute('autoComplete', 'off');
      expect(recoveryInput).toHaveAttribute('id', 'recovery-code');
      expect(recoveryInput).toHaveAttribute('placeholder', 'XXXX-XXXX-XXXX-XXXX');

      const recoveryLabel = screen.getByText(/^single-use recovery code$/i);
      expect(recoveryLabel).toHaveAttribute('for', 'recovery-code');

      expect(screen.getByRole('button', { name: /verify recovery code/i })).toBeInTheDocument();
    });
  });

  describe('RiderLoginPage', () => {
    it('renders phone and password fields with correct autocomplete and accessible labels', () => {
      mockGetRiderSession.mockResolvedValue({ success: false });
      render(<RiderLoginPage />);

      const phoneInput = screen.getByLabelText(/phone number/i);
      expect(phoneInput).toHaveAttribute('name', 'phone');
      expect(phoneInput).toHaveAttribute('autoComplete', 'username');
      expect(phoneInput).toHaveAttribute('inputMode', 'tel');
      expect(phoneInput).toHaveAttribute('id', 'rider-phone');
      expect(phoneInput).toHaveAttribute('placeholder', 'Phone Number');

      const phoneLabel = screen.getByText(/^phone number$/i);
      expect(phoneLabel).toHaveAttribute('for', 'rider-phone');

      const passwordInput = screen.getByLabelText(/^password$/i);
      expect(passwordInput).toHaveAttribute('name', 'password');
      expect(passwordInput).toHaveAttribute('autoComplete', 'current-password');
      expect(passwordInput).toHaveAttribute('id', 'rider-password');
      expect(passwordInput).toHaveAttribute('placeholder', 'Password');

      const passwordLabel = screen.getByText(/^password$/i);
      expect(passwordLabel).toHaveAttribute('for', 'rider-password');

      expect(screen.getByRole('button', { name: /^login$/i })).toBeInTheDocument();
    });
  });

  describe('ChangePasswordForm', () => {
    it('renders current, new, and confirm password fields with correct autocomplete and labels', () => {
      render(<ChangePasswordForm />);

      const currentInput = screen.getByLabelText(/current password/i);
      expect(currentInput).toHaveAttribute('name', 'currentPassword');
      expect(currentInput).toHaveAttribute('autoComplete', 'current-password');
      expect(currentInput).toHaveAttribute('id', 'current-password');

      const currentLabel = screen.getByText(/current password/i);
      expect(currentLabel).toHaveAttribute('for', 'current-password');

      const newInput = screen.getByLabelText(/^new password$/i);
      expect(newInput).toHaveAttribute('name', 'newPassword');
      expect(newInput).toHaveAttribute('autoComplete', 'new-password');
      expect(newInput).toHaveAttribute('id', 'new-password');

      const newLabel = screen.getByText(/^new password$/i);
      expect(newLabel).toHaveAttribute('for', 'new-password');

      const confirmInput = screen.getByLabelText(/confirm new password/i);
      expect(confirmInput).toHaveAttribute('name', 'confirmPassword');
      expect(confirmInput).toHaveAttribute('autoComplete', 'new-password');
      expect(confirmInput).toHaveAttribute('id', 'confirm-password');

      const confirmLabel = screen.getByText(/confirm new password/i);
      expect(confirmLabel).toHaveAttribute('for', 'confirm-password');

      expect(screen.getByRole('button', { name: /update password/i })).toBeInTheDocument();
    });
  });
});
