import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import CustomerBottomNav from '@/components/CustomerBottomNav';

describe('CustomerBottomNav', () => {
  it('marks the active tab with aria-current and the others without', () => {
    render(<CustomerBottomNav activeTab="home" onSelect={() => {}} cartCount={0} />);
    expect(screen.getByRole('button', { name: /home/i })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: /menu/i })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('button', { name: /cart/i })).not.toHaveAttribute('aria-current');
  });

  it('calls onSelect with the tapped tab id', () => {
    const onSelect = vi.fn();
    render(<CustomerBottomNav activeTab="home" onSelect={onSelect} cartCount={0} />);
    fireEvent.click(screen.getByRole('button', { name: /menu/i }));
    expect(onSelect).toHaveBeenCalledWith('menu');
  });

  it('shows the cart badge only when there are items', () => {
    const { rerender } = render(<CustomerBottomNav activeTab="cart" onSelect={() => {}} cartCount={0} />);
    expect(screen.queryByText('3')).not.toBeInTheDocument();
    rerender(<CustomerBottomNav activeTab="cart" onSelect={() => {}} cartCount={3} />);
    expect(screen.getByText('3')).toBeInTheDocument();
  });
});
