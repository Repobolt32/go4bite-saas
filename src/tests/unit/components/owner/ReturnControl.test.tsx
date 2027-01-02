import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/app/actions/ownerActions', () => ({
  confirmFoodReturn: vi.fn(() => Promise.resolve({ success: true })),
  forceCloseReturn: vi.fn(() => Promise.resolve({ success: true })),
}));

import ReturnControl from '@/components/owner/ReturnControl';
import { confirmFoodReturn, forceCloseReturn } from '@/app/actions/ownerActions';
import { RETURN_FORCE_CLOSE_MINUTES } from '@/lib/cancellation';

const MINUTES = 60_000;

function overdueCreatedAt(): string {
  return new Date(Date.now() - RETURN_FORCE_CLOSE_MINUTES * MINUTES - 1000).toISOString();
}

function freshCreatedAt(): string {
  return new Date(Date.now() - 1000).toISOString();
}

describe('ReturnControl — resolve a pending return (S2-07)', () => {
  const orderId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('confirms the handback with an empty options object and calls onDone', async () => {
    const onDone = vi.fn();
    render(<ReturnControl orderId={orderId} maxPenalty={450} returnCreatedAt={freshCreatedAt()} onDone={onDone} />);

    fireEvent.click(screen.getByText('Confirm food returned'));

    await waitFor(() => expect(confirmFoodReturn).toHaveBeenCalledWith(orderId, {}));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(forceCloseReturn).not.toHaveBeenCalled();
  });

  it('requires a reason for a 100% penalty and submits the capped order amount', async () => {
    render(<ReturnControl orderId={orderId} maxPenalty={450} returnCreatedAt={freshCreatedAt()} />);

    fireEvent.click(screen.getByText('Confirm with penalty'));
    expect(screen.getByTestId('penalty-panel')).toBeInTheDocument();
    expect(screen.getByText(/100% Penalty — ₹450/)).toBeInTheDocument();

    fireEvent.click(screen.getByText('Confirm with 100% Penalty (₹450)'));
    expect(await screen.findByText('Penalty reason is required')).toBeInTheDocument();
    expect(confirmFoodReturn).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Penalty reason'), {
      target: { value: 'Rider damaged the box' },
    });
    fireEvent.click(screen.getByText('Confirm with 100% Penalty (₹450)'));

    await waitFor(() =>
      expect(confirmFoodReturn).toHaveBeenCalledWith(orderId, {
        withPenalty: true,
        penaltyReason: 'Rider damaged the box',
        penaltyAmount: 450,
      }),
    );
  });

  it('supports a custom penalty amount within the order cap', async () => {
    render(<ReturnControl orderId={orderId} maxPenalty={450} />);

    fireEvent.click(screen.getByText('Confirm with penalty'));
    fireEvent.click(screen.getByLabelText('Custom Penalty amount'));

    // No amount entered yet: submit is refused client-side.
    fireEvent.change(screen.getByLabelText('Penalty reason'), { target: { value: 'Partial spill' } });
    fireEvent.click(screen.getByText('Confirm with Penalty'));
    expect(await screen.findByText('Enter a penalty amount between ₹1 and ₹450')).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('₹1 – ₹450'), { target: { value: '120' } });
    fireEvent.click(screen.getByText('Confirm with ₹120 Penalty'));

    await waitFor(() =>
      expect(confirmFoodReturn).toHaveBeenCalledWith(orderId, {
        withPenalty: true,
        penaltyReason: 'Partial spill',
        penaltyAmount: 120,
      }),
    );
  });

  it('shows that no penalty is possible when the order has no refundable value', () => {
    render(<ReturnControl orderId={orderId} maxPenalty={0} />);
    fireEvent.click(screen.getByText('Confirm with penalty'));
    expect(screen.getByText('No penalty possible on this order')).toBeInTheDocument();
    expect(screen.queryByText(/SELECT PENALTY AMOUNT/)).not.toBeInTheDocument();
  });

  it('hides the overdue force-close action until RETURN_FORCE_CLOSE_MINUTES have elapsed', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-01T10:00:00.000Z'));
    const createdAt = new Date(
      Date.parse('2027-01-01T10:00:00.000Z') - RETURN_FORCE_CLOSE_MINUTES * MINUTES + 5000,
    ).toISOString();

    render(<ReturnControl orderId={orderId} returnCreatedAt={createdAt} />);
    expect(screen.queryByText('Food not returned')).not.toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(screen.getByText('Food not returned')).toBeInTheDocument();
  });

  it('force-closes an overdue return with reason, evidence URL, and optional food-cost deduction', async () => {
    render(<ReturnControl orderId={orderId} maxPenalty={450} returnCreatedAt={overdueCreatedAt()} />);

    fireEvent.click(screen.getByText('Food not returned'));
    expect(screen.getByTestId('force-close-panel')).toBeInTheDocument();
    expect(screen.getByText(/Also deduct food cost \(₹450\)/)).toBeInTheDocument();

    // Missing reason is refused without calling the action.
    fireEvent.click(screen.getByText('Close return'));
    expect(await screen.findByText('Reason is required to force-close')).toBeInTheDocument();
    expect(forceCloseReturn).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Force close reason'), {
      target: { value: 'Rider did not return food' },
    });
    fireEvent.change(screen.getByLabelText('Evidence URL'), {
      target: { value: 'https://example.com/photo.jpg' },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByText('Close return'));

    await waitFor(() =>
      expect(forceCloseReturn).toHaveBeenCalledWith(orderId, {
        reason: 'Rider did not return food',
        evidenceUrl: 'https://example.com/photo.jpg',
        deductFoodCost: true,
      }),
    );
    expect(confirmFoodReturn).not.toHaveBeenCalled();
  });

  it('omits empty evidence and keeps deductFoodCost false by default', async () => {
    render(<ReturnControl orderId={orderId} maxPenalty={450} canForceClose />);

    fireEvent.click(screen.getByText('Food not returned'));
    fireEvent.change(screen.getByLabelText('Force close reason'), {
      target: { value: 'No handback proof' },
    });
    fireEvent.click(screen.getByText('Close return'));

    await waitFor(() =>
      expect(forceCloseReturn).toHaveBeenCalledWith(orderId, {
        reason: 'No handback proof',
        evidenceUrl: undefined,
        deductFoodCost: false,
      }),
    );
  });

  it('uses the shared 20-minute default window', () => {
    expect(RETURN_FORCE_CLOSE_MINUTES).toBe(20);
  });

  it('honors a server-configured force-close window prop', async () => {
    const createdAt = new Date(Date.now() - 30 * MINUTES).toISOString();
    const { rerender } = render(
      <ReturnControl orderId={orderId} returnCreatedAt={createdAt} forceCloseMinutes={120} />,
    );
    expect(screen.queryByText('Food not returned')).not.toBeInTheDocument();

    const oldCreatedAt = new Date(Date.now() - 121 * MINUTES).toISOString();
    rerender(
      <ReturnControl orderId={orderId} returnCreatedAt={oldCreatedAt} forceCloseMinutes={120} />,
    );
    expect(screen.getByText('Food not returned')).toBeInTheDocument();
  });

  it('surfaces an action failure and does not call onDone', async () => {
    vi.mocked(confirmFoodReturn).mockResolvedValueOnce({
      success: false,
      error: 'Return already resolved',
    });
    const onDone = vi.fn();
    render(<ReturnControl orderId={orderId} onDone={onDone} />);

    fireEvent.click(screen.getByText('Confirm food returned'));

    expect(await screen.findByText('Return already resolved')).toBeInTheDocument();
    expect(onDone).not.toHaveBeenCalled();
  });
});
