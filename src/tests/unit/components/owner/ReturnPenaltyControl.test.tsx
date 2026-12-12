import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/app/actions/ownerActions', () => ({
  fileReturnPenalty: vi.fn(() => Promise.resolve({ success: true, data: { penaltyAmount: 590 } })),
}));

import ReturnPenaltyControl from '@/components/owner/ReturnPenaltyControl';
import { fileReturnPenalty } from '@/app/actions/ownerActions';

describe('ReturnPenaltyControl (S2-07)', () => {
  const orderId = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sends the reason, evidence, and capped amount', async () => {
    render(<ReturnPenaltyControl orderId={orderId} maxPenalty={590} />);

    fireEvent.change(screen.getByLabelText('Penalty reason'), {
      target: { value: 'Food never came back' },
    });
    fireEvent.change(screen.getByLabelText('Penalty evidence URL'), {
      target: { value: 'https://example.com/photo.jpg' },
    });
    fireEvent.change(screen.getByLabelText('Penalty amount (max ₹590)'), {
      target: { value: '9999' },
    });

    fireEvent.click(screen.getByText('File penalty'));

    await waitFor(() => expect(fileReturnPenalty).toHaveBeenCalledTimes(1));
    expect(fileReturnPenalty).toHaveBeenCalledWith(orderId, {
      amount: 9999,
      reason: 'Food never came back',
      evidenceUrl: 'https://example.com/photo.jpg',
    });
  });

  it('shows the server refusal when evidence is missing', async () => {
    vi.mocked(fileReturnPenalty).mockResolvedValueOnce({ success: false, error: 'Evidence is required' });
    render(<ReturnPenaltyControl orderId={orderId} maxPenalty={590} />);

    fireEvent.change(screen.getByLabelText('Penalty reason'), {
      target: { value: 'Food never came back' },
    });
    fireEvent.click(screen.getByText('File penalty'));

    expect(await screen.findByText('Evidence is required')).toBeInTheDocument();
  });
});
