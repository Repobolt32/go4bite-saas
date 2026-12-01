import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import PickupCodeEntry from './PickupCodeDisplay';
import { verifyRiderPickupCode } from '@/app/actions/riderActions';

const routerMocks = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: routerMocks.refresh }) }));
vi.mock('@/app/actions/riderActions', () => ({
  verifyRiderPickupCode: vi.fn(),
}));

const PROPS = {
  orderId: 'order-1',
  sessionToken: 'tok',
  riderId: 'rider-1',
  orderStatus: 'ready',
};

beforeEach(() => {
  vi.clearAllMocks();
  routerMocks.refresh.mockClear();
});

describe('PickupCodeEntry', () => {
  it('renders an entry box and never the code itself', () => {
    render(<PickupCodeEntry {...PROPS} />);
    expect(screen.getByLabelText('Pickup code')).toBeInTheDocument();
    expect(screen.queryByText(/^\d{6}$/)).not.toBeInTheDocument();
  });

  it('disables the input until the order is ready', () => {
    render(<PickupCodeEntry {...PROPS} orderStatus="preparing" />);
    expect(screen.getByLabelText('Pickup code')).toBeDisabled();
    expect(screen.getByText(/waiting for the restaurant/i)).toBeInTheDocument();
  });

  it('submits the typed code and refreshes on success', async () => {
    const onVerified = vi.fn();
    vi.mocked(verifyRiderPickupCode).mockResolvedValue({
      success: true,
      data: { orderIds: ['order-1'] },
    } as never);

    render(<PickupCodeEntry {...PROPS} onPickupVerified={onVerified} />);
    fireEvent.change(screen.getByLabelText('Pickup code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: /confirm pickup/i }));

    await waitFor(() => {
      expect(verifyRiderPickupCode).toHaveBeenCalledWith('tok', 'order-1', 'rider-1', '123456');
      expect(onVerified).toHaveBeenCalled();
      expect(routerMocks.refresh).toHaveBeenCalled();
    });
  });

  it('shows the server error and does not refresh on a wrong code', async () => {
    vi.mocked(verifyRiderPickupCode).mockResolvedValue({
      success: false,
      error: 'Incorrect pickup code. 4 attempts left.',
    } as never);

    render(<PickupCodeEntry {...PROPS} />);
    fireEvent.change(screen.getByLabelText('Pickup code'), { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: /confirm pickup/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('4 attempts left');
    });
    expect(routerMocks.refresh).not.toHaveBeenCalled();
  });

  it('blocks a short code without calling the server', () => {
    render(<PickupCodeEntry {...PROPS} />);
    fireEvent.change(screen.getByLabelText('Pickup code'), { target: { value: '123' } });
    expect(screen.getByRole('button', { name: /confirm pickup/i })).toBeDisabled();
    expect(verifyRiderPickupCode).not.toHaveBeenCalled();
  });
});
