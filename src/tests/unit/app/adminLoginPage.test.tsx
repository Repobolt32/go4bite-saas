import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

const licenseState = vi.fn();
vi.mock('@/app/actions/licenseActions', () => ({ getPublicLicenseState: (...a: unknown[]) => licenseState(...a) }));
vi.mock('@/app/actions/authActions', () => ({ login: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));

import AdminLoginPage from '@/app/admin/login/page';

describe('AdminLoginPage license states', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows the renewal card when locked', async () => {
    licenseState.mockResolvedValue({ locked: true });
    render(<AdminLoginPage />);
    await waitFor(() => expect(screen.getByText(/trial ended/i)).toBeInTheDocument());
    expect(screen.queryByLabelText(/security password/i)).not.toBeInTheDocument();
  });

  it('shows the password form when not locked', async () => {
    licenseState.mockResolvedValue({ locked: false });
    render(<AdminLoginPage />);
    await waitFor(() => expect(screen.getByText(/enter the secret key/i)).toBeInTheDocument());
    expect(screen.getByLabelText(/security password/i)).toBeInTheDocument();
  });
});
