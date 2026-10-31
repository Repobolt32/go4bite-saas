import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import CheckoutSummary from '@/components/CheckoutSummary';
import type { CartItem } from '@/types/menu';

const mocks = vi.hoisted(() => ({
  mockUseCart: vi.fn(),
}));

vi.mock('@/hooks/useCart', () => ({
  useCart: () => mocks.mockUseCart(),
}));

const items: CartItem[] = [
  { id: '1', name: 'Butter Chicken', price: 350, category: 'Main Course', tags: [], is_available: true, quantity: 2 },
];

describe('CheckoutSummary', () => {
  const addToCart = vi.fn();
  const removeFromCart = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockUseCart.mockReturnValue({ items, addToCart, removeFromCart, mounted: true });
  });

  it('shows line items with steppers and no fee or tax rows', () => {
    render(<CheckoutSummary />);
    expect(screen.getByText('Butter Chicken')).toBeInTheDocument();
    expect(screen.getByText('Rs 700')).toBeInTheDocument();
    expect(screen.getByLabelText('Increase Butter Chicken quantity')).toBeInTheDocument();
    expect(screen.queryByText(/subtotal/i)).toBeNull();
    expect(screen.queryByText(/gst/i)).toBeNull();
    expect(screen.queryByText(/delivery/i)).toBeNull();
    expect(screen.queryByText(/^total$/i)).toBeNull();
  });

  it('wires the stepper to cart mutations', () => {
    render(<CheckoutSummary />);
    fireEvent.click(screen.getByLabelText('Increase Butter Chicken quantity'));
    expect(addToCart).toHaveBeenCalledWith(items[0]);
    fireEvent.click(screen.getByLabelText('Decrease Butter Chicken quantity'));
    expect(removeFromCart).toHaveBeenCalledWith('1');
  });

  it('renders the empty state when the cart is empty', () => {
    mocks.mockUseCart.mockReturnValue({ items: [], addToCart, removeFromCart, mounted: true });
    render(<CheckoutSummary />);
    expect(screen.getByText('Your cart is empty.')).toBeInTheDocument();
  });
});
