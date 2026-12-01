import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import PickupCodePanel from '@/components/owner/PickupCodePanel';
import { getOrderPickupCode } from '@/app/actions/ownerActions';

vi.mock('@/app/actions/ownerActions', () => ({
  getOrderPickupCode: vi.fn(),
}));

describe('PickupCodePanel', () => {
  it('shows the code and the rider-entry instruction', async () => {
    vi.mocked(getOrderPickupCode).mockResolvedValue({
      success: true,
      data: { code: '123456' },
    } as never);

    render(<PickupCodePanel orderId="order-1" />);

    expect(await screen.findByText('123456')).toBeInTheDocument();
    expect(
      screen.getByText(/rider enters it in the app/i),
    ).toBeInTheDocument();
  });

  it('renders nothing when the code is closed', async () => {
    vi.mocked(getOrderPickupCode).mockResolvedValue({
      success: true,
      data: { code: null },
    } as never);

    const { container } = render(<PickupCodePanel orderId="order-1" />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(container).toBeEmptyDOMElement();
  });
});
