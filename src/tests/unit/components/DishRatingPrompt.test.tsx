import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  getOrderRatings: vi.fn().mockResolvedValue({ success: true, data: [] }),
  submitDishRatings: vi.fn().mockResolvedValue({ success: true }),
}));
vi.mock('@/app/actions/ratingActions', () => mocks);

import DishRatingPrompt from '@/components/DishRatingPrompt';

const ITEM = '22222222-2222-4222-8222-222222222222';

beforeEach(() => vi.clearAllMocks());

describe('DishRatingPrompt', () => {
  it('submits the selected star rating for a dish', async () => {
    render(<DishRatingPrompt orderId="o1" items={[{ id: ITEM, name: 'Paneer Tikka' }]} />);
    fireEvent.click(await screen.findByRole('button', { name: /rate paneer tikka 4 stars/i }));
    fireEvent.click(screen.getByRole('button', { name: /submit rating/i }));
    await waitFor(() =>
      expect(mocks.submitDishRatings).toHaveBeenCalledWith('o1', [
        { menuItemId: ITEM, rating: 4, comment: undefined },
      ])
    );
  });
});
