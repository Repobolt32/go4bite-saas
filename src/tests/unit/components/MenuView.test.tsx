import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import MenuView from '@/components/MenuView';
import type { MenuItem } from '@/types/menu';

const items: MenuItem[] = [
  { id: '1', name: 'Butter Chicken', price: 350, category: 'Main Course', tags: ['Most Ordered'], is_available: true },
];

const base = {
  categories: ['Main Course', 'Rice'],
  activeCategory: 'All' as const,
  items,
  loading: false,
  getQuantity: () => 0,
  onAdd: () => {},
  onRemove: () => {},
};

describe('MenuView', () => {
  it('renders category controls and the card grid', () => {
    render(<MenuView {...base} onSelectCategory={() => {}} />);
    expect(screen.getAllByRole('button', { name: 'Main Course' }).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByLabelText('Add Butter Chicken to cart')).toBeInTheDocument();
  });

  it('reports category selection', () => {
    const onSelectCategory = vi.fn();
    render(<MenuView {...base} onSelectCategory={onSelectCategory} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Main Course' })[0]);
    expect(onSelectCategory).toHaveBeenCalledWith('Main Course');
  });

  it('shows the empty state and no Most Ordered strip', () => {
    render(<MenuView {...base} items={[]} onSelectCategory={() => {}} />);
    expect(screen.getByText('No dishes found in this category.')).toBeInTheDocument();
    expect(screen.queryByText(/most ordered/i)).not.toBeInTheDocument();
  });

  it('renders a Veg only pill reflecting state and reports toggles', () => {
    const onToggleVegOnly = vi.fn();
    render(<MenuView {...base} vegOnly={false} onToggleVegOnly={onToggleVegOnly} onSelectCategory={() => {}} />);
    const pill = screen.getByRole('button', { name: /veg only/i });
    expect(pill).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(pill);
    expect(onToggleVegOnly).toHaveBeenCalled();
  });
});
