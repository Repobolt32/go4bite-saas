import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/app/actions/ownerActions', () => ({
  confirmFoodReturn: vi.fn(() => Promise.resolve({ success: true })),
  forceCloseReturn: vi.fn(() => Promise.resolve({ success: true })),
}));

import ReturnControl from '@/components/owner/ReturnControl';
import { confirmFoodReturn, forceCloseReturn } from '@/app/actions/ownerActions';
import { RETURN_FORCE_CLOSE_MINUTES } from '@/lib/cancellation';

describe('ReturnControl — resolve a pending return (S2-07)', () => {
  const orderId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('confirms the handback without a penalty', async () => {
    render(<ReturnControl orderId={orderId} canForceClose={false} />);

    fireEvent.click(screen.getByText('Confirm food returned'));

    await waitFor(() => expect(confirmFoodReturn).toHaveBeenCalledWith(orderId));
    expect(screen.queryByText('Confirm with penalty')).not.toBeInTheDocument();
  });

  it('force-close requires a reason and sends reason + evidence URL', async () => {
    render(<ReturnControl orderId={orderId} canForceClose handedBackAt={new Date().toISOString()} />);

    const fcReason = await screen.findByPlaceholderText('Reason for force close');
    const evidenceInput = screen.getByPlaceholderText('Evidence URL');

    fireEvent.change(fcReason, { target: { value: 'Rider did not return food' } });
    fireEvent.change(evidenceInput, { target: { value: 'https://example.com/photo.jpg' } });

    expect(screen.getByText(/Handed back at/)).toBeInTheDocument();
    expect(screen.queryByText(/Also deduct food cost/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('Force close'));

    await waitFor(() => expect(forceCloseReturn).toHaveBeenCalledTimes(1));
    expect(forceCloseReturn).toHaveBeenCalledWith(orderId, {
      reason: 'Rider did not return food',
      evidenceUrl: 'https://example.com/photo.jpg',
    });
    expect(confirmFoodReturn).not.toHaveBeenCalled();
  });

  it('refuses force-close without a reason', async () => {
    render(<ReturnControl orderId={orderId} canForceClose />);

    fireEvent.click(screen.getByText('Force close'));

    expect(await screen.findByText('Reason is required to force-close')).toBeInTheDocument();
    expect(forceCloseReturn).not.toHaveBeenCalled();
  });

  it('disabled force-close button carries the 120-minute title', () => {
    render(<ReturnControl orderId={orderId} canForceClose={false} />);
    const btn = screen.getByText('Force close');
    expect(btn).toBeDisabled();
    expect(btn.getAttribute('title')).toBe(`Available after ${RETURN_FORCE_CLOSE_MINUTES} minutes`);
    expect(RETURN_FORCE_CLOSE_MINUTES).toBe(120);
  });
});
