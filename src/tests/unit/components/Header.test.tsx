import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

vi.mock('framer-motion', () => ({
  motion: new Proxy(
    {},
    {
      get: () =>
        ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) =>
          <div {...rest}>{children}</div>,
    },
  ),
}));

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: ReactNode; href?: string; className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
}));

vi.mock('../../../../config/restaurant', () => ({
  restaurant: { name: 'Resto' },
}));

import Header from '@/components/Header';

describe('Header', () => {
  it('renders the Track Order action by default', () => {
    render(<Header />);
    expect(screen.getByLabelText('Track Order')).toBeInTheDocument();
  });

  it('replaces the Track Order action with the provided right slot', () => {
    render(<Header rightSlot={<span data-testid="order-status-heading">out for delivery</span>} />);
    expect(screen.queryByLabelText('Track Order')).not.toBeInTheDocument();
    expect(screen.getByTestId('order-status-heading').textContent).toBe('out for delivery');
  });

  it('leaves track headers without a location chip and renders one only when tenantId is provided', () => {
    localStorage.clear();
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

    const { rerender } = render(<Header variant="light" />);
    expect(screen.queryByTestId('header-location-chip')).not.toBeInTheDocument();

    rerender(<Header variant="light" tenantId={null} />);
    expect(screen.queryByTestId('header-location-chip')).not.toBeInTheDocument();

    rerender(<Header variant="light" tenantId="tenant-a" />);
    expect(screen.getByTestId('header-location-chip')).toHaveTextContent('Delivery at Home');
  });
});
