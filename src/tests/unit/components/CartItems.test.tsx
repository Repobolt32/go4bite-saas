import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import CartItems from '@/components/CartItems';
import type { CartItem } from '@/types/menu';

const items: CartItem[] = [
  {
    id: '1',
    name: 'Butter Chicken',
    price: 350,
    category: 'Main Course',
    tags: [],
    is_available: true,
    quantity: 2,
  },
];

describe('CartItems', () => {
  it('renders each line item with quantity-extended total', () => {
    render(<CartItems items={items} onRemove={() => {}} onIncrease={() => {}} />);
    expect(screen.getByText('Butter Chicken')).toBeInTheDocument();
    expect(screen.getByText('Rs 700')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
  });

  it('decrements via the minus stepper and increments via the plus stepper', () => {
    const onRemove = vi.fn();
    const onIncrease = vi.fn();
    render(<CartItems items={items} onRemove={onRemove} onIncrease={onIncrease} />);
    fireEvent.click(screen.getByLabelText('Decrease Butter Chicken quantity'));
    expect(onRemove).toHaveBeenCalledWith('1');
    fireEvent.click(screen.getByLabelText('Increase Butter Chicken quantity'));
    expect(onIncrease).toHaveBeenCalledWith(items[0]);
  });

  it('labels the minus stepper as remove when quantity is one', () => {
    const onRemove = vi.fn();
    render(<CartItems items={[{ ...items[0], quantity: 1 }]} onRemove={onRemove} />);
    fireEvent.click(screen.getByLabelText('Remove Butter Chicken from cart'));
    expect(onRemove).toHaveBeenCalledWith('1');
  });
});
