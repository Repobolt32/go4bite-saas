import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const mockChangePassword = vi.fn();
vi.mock('@/app/actions/authActions', () => ({
  changePassword: (...args: unknown[]) => mockChangePassword(...args),
}));

import ChangePasswordForm from '@/components/admin/ChangePasswordForm';

function fill(current: string, next: string, confirm: string) {
  fireEvent.change(screen.getByLabelText(/current password/i), { target: { value: current } });
  fireEvent.change(screen.getByLabelText(/^new password$/i), { target: { value: next } });
  fireEvent.change(screen.getByLabelText(/confirm new password/i), { target: { value: confirm } });
}

describe('ChangePasswordForm', () => {
  beforeEach(() => vi.clearAllMocks());

  it('warns that changing the password signs out existing sessions', () => {
    render(<ChangePasswordForm />);
    expect(screen.getByText(/signs out every admin session/i)).toBeInTheDocument();
  });

  it('blocks submit when confirm does not match', async () => {
    render(<ChangePasswordForm />);
    fill('old-password-1', 'brand-new-pass-123', 'different-pass-123');
    fireEvent.click(screen.getByRole('button', { name: /update password/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/do not match/i);
    expect(mockChangePassword).not.toHaveBeenCalled();
  });

  it('blocks submit when new password is shorter than 12', async () => {
    render(<ChangePasswordForm />);
    fill('old-password-1', 'short', 'short');
    fireEvent.click(screen.getByRole('button', { name: /update password/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/at least 12 characters/i);
    expect(mockChangePassword).not.toHaveBeenCalled();
  });

  it('shows success after the action resolves', async () => {
    mockChangePassword.mockResolvedValue({ success: true });
    render(<ChangePasswordForm />);
    fill('old-password-1', 'brand-new-pass-123', 'brand-new-pass-123');
    fireEvent.click(screen.getByRole('button', { name: /update password/i }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/password updated/i));
    expect(mockChangePassword).toHaveBeenCalledWith('old-password-1', 'brand-new-pass-123');
  });

  it('surfaces the action error', async () => {
    mockChangePassword.mockResolvedValue({ success: false, error: 'Current password is incorrect' });
    render(<ChangePasswordForm />);
    fill('wrong-password-1', 'brand-new-pass-123', 'brand-new-pass-123');
    fireEvent.click(screen.getByRole('button', { name: /update password/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/current password is incorrect/i);
  });
});
