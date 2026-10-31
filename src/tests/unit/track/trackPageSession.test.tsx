import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import type { ReactNode } from 'react';

const navMocks = vi.hoisted(() => ({ redirect: vi.fn(), refresh: vi.fn() }));
const trackMocks = vi.hoisted(() => ({
  getRecentOrdersForSession: vi.fn(),
  recoverOrdersByPhone: vi.fn(),
}));
const authMocks = vi.hoisted(() => ({ verifyCustomerSession: vi.fn() }));

vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    navMocks.redirect(url);
    const err = new Error('NEXT_REDIRECT');
    (err as unknown as { digest: string }).digest = `NEXT_REDIRECT;replace;${url};307;`;
    throw err;
  },
  useRouter: () => ({ refresh: navMocks.refresh }),
}));

vi.mock('@/app/actions/trackActions', () => ({
  getRecentOrdersForSession: trackMocks.getRecentOrdersForSession,
  recoverOrdersByPhone: trackMocks.recoverOrdersByPhone,
}));

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: authMocks.verifyCustomerSession,
}));

vi.mock('@/components/Header', () => ({
  default: () => <header data-testid="mock-header" />,
}));

vi.mock('framer-motion', () => ({
  motion: new Proxy(
    {},
    {
      get: () =>
        ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) =>
          <div {...rest}>{children}</div>,
    },
  ),
  AnimatePresence: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: ReactNode; href?: string; className?: string }) => (
    <a href={href} className={className}>
      {children}
    </a>
  ),
}));

import TrackPage from '@/app/track/page';

describe('GAP-4 [C4.5, C4.6]: /track session-driven page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    trackMocks.getRecentOrdersForSession.mockReset();
    trackMocks.recoverOrdersByPhone.mockReset();
    navMocks.redirect.mockClear();
    navMocks.refresh.mockClear();
  });

  it('redirects to /track/{phone} when valid customer session exists', async () => {
    authMocks.verifyCustomerSession.mockResolvedValue({
      success: true,
      session: {
        phone: '9876543210',
        orderIds: ['ord-1', 'ord-2'],
        phoneVerified: true,
      },
    });

    await expect(TrackPage()).rejects.toThrow('NEXT_REDIRECT');
    expect(navMocks.redirect).toHaveBeenCalledTimes(1);
    expect(navMocks.redirect).toHaveBeenCalledWith('/track/9876543210');
  });

  it('guest session with orderIds.length > 0 → getRecentOrdersForSession called; order renders; no phone input; heading Recent Orders', async () => {
    authMocks.verifyCustomerSession.mockResolvedValue({
      success: true,
      session: {
        phone: '',
        orderIds: ['11111111-1111-1111-1111-111111111111'],
        phoneVerified: false,
      },
    });

    const fakeOrder = {
      id: '11111111-1111-1111-1111-111111111111',
      friendly_id: 'GO-1234',
      order_status: 'preparing',
      created_at: '2026-10-17T05:00:00Z',
      total_amount: 450,
      items: [{ name: 'Paneer', quantity: 1 }],
    };
    trackMocks.getRecentOrdersForSession.mockResolvedValue([fakeOrder]);

    const pageElement = await TrackPage();
    const { container } = render(pageElement);

    expect(trackMocks.getRecentOrdersForSession).toHaveBeenCalledTimes(1);

    // friendly id rendered as #GO-1234, status, amount
    expect(await screen.findByText('#GO-1234')).toBeInTheDocument();
    expect(screen.getByText(/preparing/i)).toBeInTheDocument();
    expect(screen.getByText(/Rs 450/)).toBeInTheDocument();

    // heading is Recent Orders
    expect(screen.getByRole('heading', { name: /Recent Orders/i })).toBeInTheDocument();

    // no phone input / recovery form
    expect(container.querySelectorAll('input[type="tel"]').length).toBe(0);
    expect(container.querySelectorAll('input').length).toBe(0);
  });

  it('no session → empty state h1 "No orders to track yet", Browse Menu link to /, exactly one tel input', async () => {
    authMocks.verifyCustomerSession.mockResolvedValue({
      success: false,
      error: 'Unauthorized',
    });

    const pageElement = await TrackPage();
    const { container } = render(pageElement);

    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading).toBeInTheDocument();
    expect(heading.textContent).toBe('No orders to track yet');

    const browseLink = screen.getByRole('link', { name: /Browse Menu/i });
    expect(browseLink).toBeInTheDocument();
    expect(browseLink).toHaveAttribute('href', '/');

    // exactly one tel input (recovery form)
    await waitFor(() => {
      expect(container.querySelectorAll('input[type="tel"]').length).toBe(1);
    });
    expect(container.querySelectorAll('input[type="tel"]').length).toBe(1);
  });

  it('session { phone: "", orderIds: [] } → empty + recovery form, no redirect, action not called', async () => {
    authMocks.verifyCustomerSession.mockResolvedValue({
      success: true,
      session: {
        phone: '',
        orderIds: [],
        phoneVerified: false,
      },
    });

    const pageElement = await TrackPage();
    const { container } = render(pageElement);

    expect(navMocks.redirect).not.toHaveBeenCalled();
    expect(trackMocks.getRecentOrdersForSession).not.toHaveBeenCalled();

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('No orders to track yet');
    await waitFor(() => {
      expect(container.querySelectorAll('input[type="tel"]').length).toBe(1);
    });
    expect(container.querySelectorAll('input[type="tel"]').length).toBe(1);
  });

  it('no auth-leak copy in rendered text', async () => {
    authMocks.verifyCustomerSession.mockResolvedValue({
      success: false,
      error: 'Unauthorized',
    });

    const pageElement = await TrackPage();
    const { container } = render(pageElement);

    // ensure recovery form is mounted before reading text
    await waitFor(() => {
      expect(container.querySelectorAll('input[type="tel"]').length).toBe(1);
    });

    expect(container.textContent).not.toMatch(/unauthorized|session|cookie|jwt|token|login|missing/i);
  });
});
