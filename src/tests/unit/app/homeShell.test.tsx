import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { MenuItem, CartItem } from '@/types/menu';

const h = vi.hoisted(() => {
  const menuItems = [
    { id: '1', name: 'Butter Chicken', price: 350, category: 'Main Course', tags: ['Most Ordered'], is_available: true },
    { id: '2', name: 'Jeera Rice', price: 150, category: 'Rice', tags: [], is_available: true, image_url: '/images/jeera-rice.png' },
  ] as MenuItem[];
  const cart = {
    items: [] as CartItem[],
    addToCart: () => {},
    removeFromCart: () => {},
    totalItems: 0,
    totalPrice: 0,
    mounted: true,
    reconcileCart: () => {},
  };
  return { menuItems, cart };
});

vi.mock('@/hooks/useMenu', () => ({
  useMenu: () => ({ menuItems: h.menuItems, categories: ['Main Course', 'Rice'], loading: false, loaded: true, allItemIds: [] }),
}));

vi.mock('@/hooks/useCart', () => ({ useCart: () => h.cart }));



vi.mock('@/components/LiveOrderBanner', () => ({ default: () => null }));

vi.mock('../../../../config/restaurant', () => ({
  restaurant: {
    name: 'Resto',
    tagline: 'Authentic Taste. Delivered Fresh.',
    yearsTagline: 'Since 1990',
    city: 'City',
    heroImage: '/hero-dish-isolated-pure.png',
    heroAlt: 'Signature dish',
  },
}));

import Home from '@/components/HomeClient';

describe('customer tab shell', () => {
  beforeEach(() => {
    localStorage.clear();
    h.cart.totalItems = 0;
    h.cart.totalPrice = 0;
    h.cart.items = [];
  });

  it('defaults to the Home feed with the Home tab active', () => {
    render(<Home tenantId="tenant-a" initial={null} />);
    expect(screen.getByRole('heading', { name: 'Highly Ordered' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /home/i })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('main')).toBeInTheDocument();
  });

  it('switches to the Menu view and Cart view', () => {
    render(<Home tenantId="tenant-a" initial={null} />);
    fireEvent.click(screen.getByRole('button', { name: /^menu$/i }));
    expect(screen.getAllByRole('button', { name: 'Main Course' }).length).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByRole('button', { name: /^cart$/i }));
    expect(screen.getByText('Your cart is empty.')).toBeInTheDocument();
  });

  it('shows the checkout bar once the cart has items', () => {
    h.cart.totalItems = 1;
    h.cart.totalPrice = 350;
    render(<Home tenantId="tenant-a" initial={null} />);
    expect(screen.getByRole('link', { name: /checkout/i })).toHaveAttribute('href', '/checkout');
  });

  it('shows the Hero on the home tab and its CTA switches to the Menu tab', () => {
    render(<Home tenantId="tenant-a" initial={null} />);
    fireEvent.click(screen.getByRole('button', { name: /explore menu/i }));
    expect(screen.getAllByRole('button', { name: 'Main Course' }).length).toBeGreaterThanOrEqual(1);
  });

  it('home tab: hero is flush under a light-on-dark logo and reduced headline', () => {
    render(<Home tenantId="tenant-a" initial={null} />);

    expect(screen.getByText('Resto').className).toContain('text-white');

    const main = screen.getByRole('main');
    expect(main.className).not.toContain('pt-20');
    expect(main.firstElementChild?.tagName).toBe('SECTION');

    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1.className).toContain('clamp(1.75rem,6vw,4rem)');
    expect(h1.className).not.toContain('clamp(2.25rem,8vw,5.5rem)');

    const subtext = screen.getByText(/Loved by our customers/i);
    expect(subtext.className).not.toContain('18px');
  });

  it('menu and cart tabs: header goes dark-on-light and content clears the header', () => {
    render(<Home tenantId="tenant-a" initial={null} />);

    fireEvent.click(screen.getByRole('button', { name: /^menu$/i }));
    expect(screen.getByText('Resto').className).toContain('text-gray-900');
    expect(screen.getByRole('main').firstElementChild?.className).toContain('customer-header-offset');

    fireEvent.click(screen.getByRole('button', { name: /^cart$/i }));
    expect(screen.getByText('Resto').className).toContain('text-gray-900');
    expect(screen.getByRole('main').firstElementChild?.className).toContain('customer-header-offset');
  });

  it('shows the location chip in the customer home and menu headers with theme text colours for the tenant', () => {
    localStorage.setItem(
      'resto_addresses_v1:tenant-a',
      JSON.stringify([
        {
          id: 'a1',
          label: 'Home',
          address: 'Flat 402, Sector 15, Rohini',
          lat: 28.7041,
          lng: 77.1025,
          distanceKm: 4.6,
          savedAt: 1,
        },
      ]),
    );
    render(<Home tenantId="tenant-a" initial={null} />);

    const chip = screen.getByTestId('header-location-chip');
    expect(chip).toHaveTextContent('Delivery at Home');
    expect(chip.className).toContain('text-white');
    fireEvent.click(screen.getByRole('button', { name: /^menu$/i }));
    expect(screen.getByTestId('header-location-chip').className).toContain('text-gray-900');
  });
});

