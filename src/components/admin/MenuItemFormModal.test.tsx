import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('@/app/actions/adminActions', () => ({ uploadDishImage: vi.fn() }));
vi.mock('@/lib/imageOptimization', () => ({ canOptimizeImageSrc: () => false }));

import MenuItemFormModal from '@/components/admin/MenuItemFormModal';

const categories = [{ id: 'c1', name: 'Starters', display_order: 1, is_active: true }];

function renderAdd() {
  const onSubmit = vi.fn().mockResolvedValue(true);
  render(
    <MenuItemFormModal
      isOpen
      mode="add"
      initialItem={null}
      categories={categories}
      onClose={() => {}}
      onSubmit={onSubmit}
      push={() => {}}
    />
  );
  return { onSubmit };
}

describe('MenuItemFormModal veg toggle', () => {
  it('defaults to vegetarian and reports is_veg:true on submit', async () => {
    const { onSubmit } = renderAdd();
    fireEvent.change(screen.getByLabelText(/dish name/i), { target: { value: 'Paneer' } });
    fireEvent.change(screen.getByLabelText(/price/i), { target: { value: '200' } });
    fireEvent.change(screen.getByLabelText(/category/i), { target: { value: 'c1' } });
    fireEvent.change(screen.getByLabelText(/image \(upload or url\)/i), { target: { value: 'https://example.com/p.png' } });
    fireEvent.click(screen.getByRole('button', { name: /create dish/i }));
    const arg = await onSubmit.mock.calls[0][0];
    expect(arg.is_veg).toBe(true);
  });

  it('flips to is_veg:false when the non-veg toggle is used', async () => {
    const { onSubmit } = renderAdd();
    fireEvent.click(screen.getByLabelText(/non-veg/i));
    fireEvent.change(screen.getByLabelText(/dish name/i), { target: { value: 'Chicken' } });
    fireEvent.change(screen.getByLabelText(/price/i), { target: { value: '300' } });
    fireEvent.change(screen.getByLabelText(/category/i), { target: { value: 'c1' } });
    fireEvent.change(screen.getByLabelText(/image \(upload or url\)/i), { target: { value: 'https://example.com/c.png' } });
    fireEvent.click(screen.getByRole('button', { name: /create dish/i }));
    const arg = await onSubmit.mock.calls[0][0];
    expect(arg.is_veg).toBe(false);
  });
});
