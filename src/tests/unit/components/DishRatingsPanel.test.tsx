import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  updateRatingDisplayThreshold: vi.fn(),
  push: vi.fn(),
}));

vi.mock('@/app/actions/ratingActions', () => ({
  updateRatingDisplayThreshold: mocks.updateRatingDisplayThreshold,
}));
vi.mock('@/components/ui/ToastProvider', () => ({ useToast: () => ({ push: mocks.push }) }));

import DishRatingsPanel from '@/components/admin/DishRatingsPanel';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.updateRatingDisplayThreshold.mockResolvedValue({ success: true });
});

describe('DishRatingsPanel', () => {
  it('renders per-dish average and count only (no comments or recent rows)', () => {
    render(
      <DishRatingsPanel
        threshold={3}
        rows={[
          { menuItemId: 'a', menuItemName: 'Paneer Tikka', average: 4.5, count: 12 },
        ]}
      />
    );
    expect(screen.getByText('Paneer Tikka')).toBeInTheDocument();
    expect(screen.getByText(/4\.5/)).toBeInTheDocument();
    expect(screen.getByText(/\(12\)/)).toBeInTheDocument();
    expect(screen.queryByText(/no comment/i)).not.toBeInTheDocument();
  });

  it('shows a fallback label for a deleted dish', () => {
    render(
      <DishRatingsPanel
        threshold={3}
        rows={[{ menuItemId: 'a', menuItemName: null, average: 4, count: 5 }]}
      />
    );
    expect(screen.getByText(/deleted dish/i)).toBeInTheDocument();
    expect(screen.getByText(/\(5\)/)).toBeInTheDocument();
  });

  it('saves the display threshold through the tenant-scoped action', async () => {
    render(<DishRatingsPanel threshold={3} rows={[]} />);

    fireEvent.change(screen.getByLabelText('Rating display threshold'), {
      target: { value: '5' },
    });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() => {
      expect(mocks.updateRatingDisplayThreshold).toHaveBeenCalledWith(5);
    });
    await waitFor(() => {
      expect(mocks.push).toHaveBeenCalledWith('Threshold saved.', 'success');
    });
  });

  it('shows the server error when saving the threshold fails', async () => {
    mocks.updateRatingDisplayThreshold.mockResolvedValue({
      success: false,
      error: 'Rating threshold must be a whole number between 1 and 50.',
    });
    render(<DishRatingsPanel threshold={3} rows={[]} />);

    fireEvent.change(screen.getByLabelText('Rating display threshold'), {
      target: { value: '0' },
    });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() => {
      expect(mocks.push).toHaveBeenCalledWith(
        'Rating threshold must be a whole number between 1 and 50.',
        'error'
      );
    });
  });
});
