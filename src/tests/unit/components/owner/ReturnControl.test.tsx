import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/app/actions/ownerActions', () => ({
  confirmFoodReturn: vi.fn(() => Promise.resolve({ success: true })),
  forceCloseReturn: vi.fn(() => Promise.resolve({ success: true })),
}));

import ReturnControl from '@/components/owner/ReturnControl';
import { confirmFoodReturn, forceCloseReturn } from '@/app/actions/ownerActions';
import { RETURN_FORCE_CLOSE_MINUTES } from '@/lib/cancellation';

describe('ReturnControl — penalty vs normal confirm + evidence', () => {
  const orderId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('penalty without reason shows the error and does not call confirmFoodReturn', async () => {
    render(<ReturnControl orderId={orderId} maxPenalty={590} canForceClose={false} />);

    // Reveal penalty form
    const penaltyButton = screen.getAllByText('Confirm with penalty')[0];
    fireEvent.click(penaltyButton);

    // Now the textarea should be visible
    const reasonArea = await screen.findByPlaceholderText('Penalty reason');
    expect(reasonArea).toBeInTheDocument();

    // Without filling reason, try to submit (inner button)
    const submitButtons = screen.getAllByText('Confirm with penalty');
    // The inner submit is the last one after reveal
    const innerSubmit = submitButtons[submitButtons.length - 1];
    fireEvent.click(innerSubmit);

    // Error should appear and action not called
    expect(await screen.findByText('Penalty reason is required')).toBeInTheDocument();
    expect(confirmFoodReturn).not.toHaveBeenCalled();
  });

  it('penalty clamps the amount to maxPenalty before sending', async () => {
    render(<ReturnControl orderId={orderId} maxPenalty={590} canForceClose={false} />);

    const penaltyButton = screen.getAllByText('Confirm with penalty')[0];
    fireEvent.click(penaltyButton);

    const reasonArea = await screen.findByPlaceholderText('Penalty reason');
    fireEvent.change(reasonArea, { target: { value: 'Damaged box' } });

    const amountInput = screen.getByLabelText('Deducted from rider payout (max ₹590)');
    // Should be prefilled with maxPenalty
    expect(amountInput).toHaveValue(590);

    fireEvent.change(amountInput, { target: { value: '999' } });

    const submitButtons = screen.getAllByText('Confirm with penalty');
    const innerSubmit = submitButtons[submitButtons.length - 1];
    fireEvent.click(innerSubmit);

    await waitFor(() => expect(confirmFoodReturn).toHaveBeenCalledTimes(1));
    expect(confirmFoodReturn).toHaveBeenCalledWith(orderId, {
      withPenalty: true,
      penaltyReason: 'Damaged box',
      penaltyAmount: 590,
    });
  });

  it('force-close sends reason + evidence URL (+ deductFoodCost checkbox)', async () => {
    render(<ReturnControl orderId={orderId} canForceClose maxPenalty={590} handedBackAt={new Date().toISOString()} />);

    // Force close reason textarea and evidence input should be visible when canForceClose true
    const fcReason = await screen.findByPlaceholderText('Reason for force close');
    const evidenceInput = screen.getByPlaceholderText('Evidence URL');
    const checkbox = screen.getByLabelText('Also deduct food cost (₹590) from payout');

    fireEvent.change(fcReason, { target: { value: 'Rider did not return food' } });
    fireEvent.change(evidenceInput, { target: { value: 'https://example.com/photo.jpg' } });
    fireEvent.click(checkbox);
    expect(checkbox).toBeChecked();

    // handedBackAt line
    expect(screen.getByText(/Handed back at/)).toBeInTheDocument();

    const forceCloseBtn = screen.getByText('Force close');
    fireEvent.click(forceCloseBtn);

    await waitFor(() => expect(forceCloseReturn).toHaveBeenCalledTimes(1));
    expect(forceCloseReturn).toHaveBeenCalledWith(orderId, {
      reason: 'Rider did not return food',
      evidenceUrl: 'https://example.com/photo.jpg',
      deductFoodCost: true,
    });
  });

  it('disabled force-close button carries title when canForceClose false', async () => {
    render(<ReturnControl orderId={orderId} canForceClose={false} maxPenalty={100} />);
    const btn = screen.getByText('Force close');
    expect(btn).toBeDisabled();
    expect(btn.getAttribute('title')).toBe(`Available after ${RETURN_FORCE_CLOSE_MINUTES} minutes`);
  });
});
