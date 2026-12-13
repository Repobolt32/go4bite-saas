import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

const licenseState = vi.fn();
vi.mock('@/app/actions/licenseActions', () => ({ getPublicLicenseState: (...a: unknown[]) => licenseState(...a) }));
vi.mock('@/app/actions/authActions', () => ({ login: vi.fn() }));
vi.mock('@/app/actions/totpActions', () => ({ verifyAdminSecondFactor: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/spice-garden/admin/login',
}));

import AdminLoginPage from '@/app/admin/login/page';

describe('AdminLoginPage license states', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows the renewal card when locked', async () => {
    licenseState.mockResolvedValue({ locked: true });
    render(<AdminLoginPage />);
    await waitFor(() => expect(screen.getByText(/trial ended/i)).toBeInTheDocument());
    expect(screen.queryByLabelText(/^password$/i)).not.toBeInTheDocument();
  });

  it('shows the email/password form when not locked', async () => {
    licenseState.mockResolvedValue({ locked: false });
    render(<AdminLoginPage />);
    await waitFor(() => expect(screen.getByText(/sign in with your account/i)).toBeInTheDocument());
    expect(screen.getByLabelText(/^email$/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^password$/i)).toBeInTheDocument();
  });
});
