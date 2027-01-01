import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  verifyRiderPickupCode: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));

vi.mock('@/app/actions/riderActions', () => ({
  verifyRiderPickupCode: mocks.verifyRiderPickupCode,
}));

import PickupCodeEntry from '@/components/rider/PickupCodeDisplay';

const baseProps = {
  orderId: 'order-1',
  sessionToken: 'session-token',
  riderId: 'rider-1',
  orderStatus: 'ready',
};

describe('PickupCodeEntry — rider pickup confirmation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('clears the entry immediately after a successful confirmation', async () => {
    mocks.verifyRiderPickupCode.mockResolvedValue({ success: true });
    const onPickupVerified = vi.fn();
    render(<PickupCodeEntry {...baseProps} onPickupVerified={onPickupVerified} />);

    const input = screen.getByLabelText('Pickup code');
    fireEvent.change(input, { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /confirm pickup/i }));

    await waitFor(() =>
      expect(mocks.verifyRiderPickupCode).toHaveBeenCalledWith(
        'session-token',
        'order-1',
        'rider-1',
        '123456',
      ),
    );
    await waitFor(() => expect(screen.queryByTestId('pickup-code-entry')).toBeNull());
    expect(onPickupVerified).toHaveBeenCalledTimes(1);
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });

  it('keeps the entry and shows the server error when confirmation fails', async () => {
    mocks.verifyRiderPickupCode.mockResolvedValue({
      success: false,
      error: 'Invalid pickup code',
    });
    render(<PickupCodeEntry {...baseProps} />);

    fireEvent.change(screen.getByLabelText('Pickup code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /confirm pickup/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid pickup code');
    expect(screen.getByTestId('pickup-code-entry')).toBeTruthy();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it('disables entry until the order is ready', () => {
    render(<PickupCodeEntry {...baseProps} orderStatus="preparing" />);
    const input = screen.getByLabelText('Pickup code');
    expect(input).toBeDisabled();
    expect(screen.getByRole('button', { name: /confirm pickup/i })).toBeDisabled();
    expect(screen.getByText('Waiting for the restaurant to mark the order ready.')).toBeTruthy();
  });
});
