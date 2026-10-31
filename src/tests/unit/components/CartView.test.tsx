import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import CartView from '@/components/CartView';
import type { CartItem } from '@/types/menu';

const items: CartItem[] = [
  { id: '1', name: 'Butter Chicken', price: 350, category: 'Main Course', tags: [], is_available: true, quantity: 2 },
];

describe('CartView', () => {
  it('shows an empty state that routes back to the menu', () => {
    const onBrowseMenu = vi.fn();
    render(<CartView items={[]} totalPrice={0} onRemove={() => {}} onIncrease={() => {}} onBrowseMenu={onBrowseMenu} />);
    expect(screen.getByText('Your cart is empty.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /browse menu/i }));
    expect(onBrowseMenu).toHaveBeenCalled();
  });

  it('lists items, totals, and links to checkout when non-empty', () => {
    render(<CartView items={items} totalPrice={700} onRemove={() => {}} onIncrease={() => {}} onBrowseMenu={() => {}} />);
    expect(screen.getByText('Butter Chicken')).toBeInTheDocument();
    expect(screen.getAllByText('Rs 700').length).toBe(2);
    expect(screen.getByRole('link', { name: /checkout/i })).toHaveAttribute('href', '/checkout');
  });

  it('lets the user change quantity from the cart', () => {
    const onRemove = vi.fn();
    const onIncrease = vi.fn();
    render(<CartView items={items} totalPrice={700} onRemove={onRemove} onIncrease={onIncrease} onBrowseMenu={() => {}} />);
    fireEvent.click(screen.getByLabelText('Increase Butter Chicken quantity'));
    expect(onIncrease).toHaveBeenCalledWith(items[0]);
    fireEvent.click(screen.getByLabelText('Decrease Butter Chicken quantity'));
    expect(onRemove).toHaveBeenCalledWith('1');
  });
});
