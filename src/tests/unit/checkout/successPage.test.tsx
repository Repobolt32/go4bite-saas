import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';
import SuccessPage from '@/app/checkout/success/page';

const db = vi.hoisted(() => ({ maybeSingle: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: () => ({
      select: () => ({
        eq: () => ({ maybeSingle: db.maybeSingle }),
      }),
    }),
  },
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
    },
  ),
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
}));

const UUID = '11111111-1111-4111-8111-111111111111';

async function renderPage(orderId?: string) {
  const page = await SuccessPage({
    searchParams: Promise.resolve(orderId ? { order_id: orderId } : {}),
  });
  render(page);
}

describe('GAP-4 [C4.7]: /checkout/success deep link', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.maybeSingle.mockResolvedValue({ data: null, error: null });
  });

  it('deep-links Track button to /track/order/${order_id} when order_id is present', async () => {
    const liveOrderId = '22222222-2222-4222-8222-222222222222';
    db.maybeSingle.mockResolvedValue({ data: { order_status: 'confirmed', payment_status: 'paid' }, error: null });

    await renderPage(liveOrderId);

    const trackLink = screen.getByRole('link', { name: /Track Your Order/i });
    expect(trackLink).toBeInTheDocument();
    expect(trackLink).toHaveAttribute('href', `/track/order/${liveOrderId}`);
  });

  it('falls back to /track when order_id query parameter is missing', async () => {
    await renderPage();

    const trackLink = screen.getByRole('link', { name: /Track Your Order/i });
    expect(trackLink).toBeInTheDocument();
    expect(trackLink).toHaveAttribute('href', '/track');
  });

  it('does not claim an order was placed when order_id is missing', async () => {
    await renderPage();

    expect(screen.getByText(/no order found/i)).toBeInTheDocument();
    expect(screen.queryByText(/Order Placed!/i)).toBeNull();
  });

  it('does not claim an order was placed when order_id is not a valid id', async () => {
    await renderPage('not-an-order-id');

    expect(screen.getByText(/no order found/i)).toBeInTheDocument();
    expect(screen.queryByText(/Order Placed!/i)).toBeNull();
  });

  it('provides Back to Menu link to /', async () => {
    await renderPage();

    const menuLink = screen.getByRole('link', { name: /Back to Menu/i });
    expect(menuLink).toBeInTheDocument();
    expect(menuLink).toHaveAttribute('href', '/');
  });

  it('shows the refund message instead of "Order Placed!" for a cancelled order', async () => {
    db.maybeSingle.mockResolvedValue({
      data: { order_status: 'cancelled', payment_status: 'requires_refund' },
      error: null,
    });

    await renderPage(UUID);

    expect(screen.getByText(/refund in progress/i)).toBeInTheDocument();
    expect(screen.queryByText(/Order Placed!/i)).toBeNull();
  });

  it('shows "Order Placed!" for a live order', async () => {
    db.maybeSingle.mockResolvedValue({
      data: { order_status: 'confirmed', payment_status: 'paid' },
      error: null,
    });

    await renderPage(UUID);

    expect(screen.getByText(/Order Placed!/i)).toBeInTheDocument();
  });
});
