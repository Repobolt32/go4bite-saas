import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import HomeFeed from '@/components/HomeFeed';
import type { MenuItem } from '@/types/menu';

const tagged: MenuItem[] = [
  { id: '1', name: 'Butter Chicken', price: 350, category: 'Main Course', tags: ['Most Ordered'], is_available: true },
  { id: '2', name: 'Jeera Rice', price: 150, category: 'Rice', tags: [], is_available: true, image_url: '/images/jeera-rice.png' },
];

const untagged: MenuItem[] = [
  { id: '2', name: 'Jeera Rice', price: 150, category: 'Rice', tags: [], is_available: true, image_url: '/images/jeera-rice.png' },
];

const base = { getQuantity: () => 0, onAdd: () => {}, onRemove: () => {}, onViewMenu: () => {} };

describe('HomeFeed', () => {
  it('renders only Highly Ordered dishes when tags match', () => {
    render(<HomeFeed items={tagged} loading={false} {...base} />);
    expect(screen.getByRole('heading', { name: 'Highly Ordered' })).toBeInTheDocument();
    expect(screen.getByLabelText('Add Butter Chicken to cart')).toBeInTheDocument();
    expect(screen.queryByLabelText('Add Jeera Rice to cart')).not.toBeInTheDocument();
  });

  it('hides the Highly Ordered section when nothing is tagged (no all-dishes fallback)', () => {
    render(<HomeFeed items={untagged} loading={false} {...base} />);
    expect(screen.queryByRole('heading', { name: 'Highly Ordered' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Add Jeera Rice to cart')).not.toBeInTheDocument();
    expect(screen.getByText(/no featured dishes yet/i)).toBeInTheDocument();
  });

  it('calls onViewMenu when the full-menu link is tapped', () => {
    const onViewMenu = vi.fn();
    render(<HomeFeed items={tagged} loading={false} {...base} onViewMenu={onViewMenu} />);
    fireEvent.click(screen.getByRole('button', { name: /view full menu/i }));
    expect(onViewMenu).toHaveBeenCalled();
  });

  it('shows a dish tagged only Recommended', () => {
    const recommended = [{ ...tagged[0], id: '3', name: 'Gulab Jamun', tags: ['Recommended'] }];
    render(<HomeFeed items={recommended} loading={false} {...base} />);
    expect(screen.getByRole('heading', { name: 'Highly Ordered' })).toBeInTheDocument();
    expect(screen.getByLabelText('Add Gulab Jamun to cart')).toBeInTheDocument();
  });

  it('renders no heading while loading', () => {
    render(<HomeFeed items={tagged} loading={true} {...base} />);
    expect(screen.queryByRole('heading', { name: 'Highly Ordered' })).not.toBeInTheDocument();
  });

  it('calls onViewMenu from the empty state', () => {
    const onViewMenu = vi.fn();
    render(<HomeFeed items={untagged} loading={false} {...base} onViewMenu={onViewMenu} />);
    fireEvent.click(screen.getByText(/browse the menu/i));
    expect(onViewMenu).toHaveBeenCalledTimes(1);
  });
});

