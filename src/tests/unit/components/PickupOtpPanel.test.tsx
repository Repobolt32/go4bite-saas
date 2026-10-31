import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  getOrderPickupOtp: vi.fn(),
  verifyPickupOtpByOwner: vi.fn(),
}));

vi.mock('@/app/actions/ownerActions', () => ({
  getOrderPickupOtp: mocks.getOrderPickupOtp,
  verifyPickupOtpByOwner: mocks.verifyPickupOtpByOwner,
}));

import PickupOtpPanel from '@/components/owner/PickupOtpPanel';

describe('PickupOtpPanel', () => {
  beforeEach(() => {
    mocks.getOrderPickupOtp.mockReset();
    mocks.verifyPickupOtpByOwner.mockReset();
  });

  it('never displays the code and verifies the entered code', async () => {
    mocks.getOrderPickupOtp.mockResolvedValue({
      success: true,
      data: { expiresAt: '2026-10-31T10:05:00.000Z', attempts: 0, lockedUntil: null },
    });
    mocks.verifyPickupOtpByOwner.mockResolvedValue({ success: true });

    render(<PickupOtpPanel orderId="o1" />);

    const input = await screen.findByLabelText('Owner pickup code');
    expect(screen.getByText(/^Waiting for the rider to show the code/i)).toBeInTheDocument();
    expect(screen.queryByText('13579')).toBeNull();

    fireEvent.change(input, { target: { value: '24680' } });
    expect(input).toHaveValue('24680');
    expect(screen.queryByText('13579')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));

    await waitFor(() => expect(mocks.verifyPickupOtpByOwner).toHaveBeenCalledWith('o1', '24680'));
    await waitFor(() => expect(screen.getByText('Pickup verified')).toBeInTheDocument());
    expect(screen.queryByText('13579')).toBeNull();
  });

  it('surfaces wrong-code errors with remaining attempts from the server', async () => {
    mocks.getOrderPickupOtp.mockResolvedValue({
      success: true,
      data: { expiresAt: '2026-10-31T10:05:00.000Z', attempts: 1, lockedUntil: null },
    });
    mocks.verifyPickupOtpByOwner.mockResolvedValue({
      success: false,
      error: 'Incorrect code',
      remainingAttempts: 2,
    });

    render(<PickupOtpPanel orderId="o1" />);

    const input = await screen.findByLabelText('Owner pickup code');
    fireEvent.change(input, { target: { value: '111111' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));

    await waitFor(() => expect(screen.getByText(/Incorrect code/)).toBeInTheDocument());
    expect(screen.getByText(/2 attempts left/)).toBeInTheDocument();
  });

  it('shows the lockout state and disables input when locked', async () => {
    mocks.getOrderPickupOtp.mockResolvedValue({
      success: true,
      data: { expiresAt: null, attempts: 3, lockedUntil: '2036-01-01T00:00:00.000Z' },
    });

    render(<PickupOtpPanel orderId="o1" />);

    await waitFor(() => expect(screen.getByText(/Too many wrong codes/i)).toBeInTheDocument());
    expect(screen.getByLabelText('Owner pickup code')).toBeDisabled();
  });
});
