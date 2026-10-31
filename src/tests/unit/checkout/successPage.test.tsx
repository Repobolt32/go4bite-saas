import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';
import SuccessPage from '@/app/checkout/success/page';

let mockSearchParams = new URLSearchParams();

vi.mock('next/navigation', () => ({
  useSearchParams: () => mockSearchParams,
}));

vi.mock('framer-motion', () => ({
  motion: new Proxy(
    {},
    {
      get: (_t: unknown, prop: string) =>
        prop === 'button'
          ? ({ children, ...p }: { children: React.ReactNode }) =>
              React.createElement('button', p, children)
          : prop === 'div'
          ? ({ children, ...p }: { children: React.ReactNode }) =>
              React.createElement('div', p, children)
          : ({ children }: { children: React.ReactNode }) => children,
    }
  ),
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
}));

describe('GAP-4 [C4.7]: /checkout/success deep link', () => {
  beforeEach(() => {
    mockSearchParams = new URLSearchParams();
  });

  it('deep-links Track button to /track/order/${order_id} when order_id is present', () => {
    mockSearchParams = new URLSearchParams({ order_id: 'ord-abc-789' });

    render(<SuccessPage />);

    const trackLink = screen.getByRole('link', { name: /Track Your Order/i });
    expect(trackLink).toBeInTheDocument();
    expect(trackLink).toHaveAttribute('href', '/track/order/ord-abc-789');
  });

  it('falls back to /track when order_id query parameter is missing', () => {
    mockSearchParams = new URLSearchParams();

    render(<SuccessPage />);

    const trackLink = screen.getByRole('link', { name: /Track Your Order/i });
    expect(trackLink).toBeInTheDocument();
    expect(trackLink).toHaveAttribute('href', '/track');
  });

  it('provides Back to Menu link to /', () => {
    render(<SuccessPage />);

    const menuLink = screen.getByRole('link', { name: /Back to Menu/i });
    expect(menuLink).toBeInTheDocument();
    expect(menuLink).toHaveAttribute('href', '/');
  });
});
