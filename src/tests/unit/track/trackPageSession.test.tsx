import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import type { ReactNode } from 'react';

const navMocks = vi.hoisted(() => ({ redirect: vi.fn(), refresh: vi.fn() }));
const trackMocks = vi.hoisted(() => ({
  getRecentOrdersForSession: vi.fn(),
}));
const authMocks = vi.hoisted(() => ({ verifyCustomerSession: vi.fn() }));
const tenantMocks = vi.hoisted(() => ({ getRequestTenant: vi.fn() }));

vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    navMocks.redirect(url);
    const err = new Error('NEXT_REDIRECT');
    (err as unknown as { digest: string }).digest = `NEXT_REDIRECT;replace;${url};307;`;
    throw err;
  },
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: navMocks.refresh,
  }),
}));

vi.mock('@/app/actions/trackActions', () => ({
  getRecentOrdersForSession: trackMocks.getRecentOrdersForSession,
}));

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: authMocks.verifyCustomerSession,
}));

vi.mock('@/lib/requestTenant', () => ({
  getRequestTenant: tenantMocks.getRequestTenant,
  resolveReadTenant: vi.fn(async () => ({ ok: false, kind: 'no-bridge-tenant', error: 'Unknown restaurant' })),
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

const LIVE_ORDER = {
  id: '11111111-1111-1111-1111-111111111111',
  friendly_id: 'GO-1234',
  order_status: 'preparing',
  created_at: '2026-10-17T05:00:00Z',
  total_amount: 450,
  items: [{ name: 'Paneer', quantity: 1 }],
};

function expectNoFormControls(container: HTMLElement) {
  expect(container.querySelectorAll('input')).toHaveLength(0);
  expect(container.querySelectorAll('button')).toHaveLength(0);
  expect(container.querySelector('form')).toBeNull();
}

describe('GAP-4 [C4.5, C4.6]: /track session-driven page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    trackMocks.getRecentOrdersForSession.mockReset();
    navMocks.redirect.mockClear();
    tenantMocks.getRequestTenant.mockResolvedValue({ kind: 'apex' });
    delete process.env.RECOVERY_OTP_ENABLED;
  });

  afterEach(() => {
    delete process.env.RECOVERY_OTP_ENABLED;
  });

  describe('redirect decisions', () => {
    it('redirects to /track/{phone} when a phone-verified session still has live orders', async () => {
      authMocks.verifyCustomerSession.mockResolvedValue({
        success: true,
        session: {
          phone: '9876543210',
          orderIds: ['ord-1', 'ord-2'],
          phoneVerified: true,
        },
      });
      trackMocks.getRecentOrdersForSession.mockResolvedValue([LIVE_ORDER]);

      await expect(TrackPage()).rejects.toThrow('NEXT_REDIRECT');
      expect(trackMocks.getRecentOrdersForSession).toHaveBeenCalledTimes(1);
      expect(navMocks.redirect).toHaveBeenCalledTimes(1);
      expect(navMocks.redirect).toHaveBeenCalledWith('/track/9876543210');
    });

    it('includes the tenant slug in the redirect target for a slug-routed request', async () => {
      tenantMocks.getRequestTenant.mockResolvedValue({
        kind: 'path',
        tenant: { id: 'tenant-spice', slug: 'spice' },
      });
      authMocks.verifyCustomerSession.mockResolvedValue({
        success: true,
        session: {
          phone: '9876543210',
          orderIds: ['ord-1'],
          phoneVerified: true,
        },
      });
      trackMocks.getRecentOrdersForSession.mockResolvedValue([LIVE_ORDER]);

      await expect(TrackPage()).rejects.toThrow('NEXT_REDIRECT');
      expect(navMocks.redirect).toHaveBeenCalledWith('/spice/track/9876543210');
    });
  });

  describe('session order IDs but every row deleted', () => {
    const deletedRowsSession = {
      success: true,
      session: {
        phone: '9876543210',
        orderIds: ['11111111-1111-1111-1111-111111111111'],
        phoneVerified: true,
      },
    };

    it('flag off → empty state + static recovery, no Recent Orders, no redirect', async () => {
      authMocks.verifyCustomerSession.mockResolvedValue(deletedRowsSession);
      trackMocks.getRecentOrdersForSession.mockResolvedValue([]);

      const pageElement = await TrackPage();
      const { container } = render(pageElement);

      // Decision comes from the returned rows, not the session ID count.
      expect(trackMocks.getRecentOrdersForSession).toHaveBeenCalledTimes(1);
      expect(navMocks.redirect).not.toHaveBeenCalled();

      expect(screen.queryByRole('heading', { name: /Recent Orders/i })).toBeNull();
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
        'No orders to track yet',
      );
      expect(screen.getByText(/device you ordered from/i)).toBeInTheDocument();
      expectNoFormControls(container);
    });

    it('flag on → empty state + button-first recovery, no Recent Orders, no redirect', async () => {
      process.env.RECOVERY_OTP_ENABLED = 'true';
      authMocks.verifyCustomerSession.mockResolvedValue(deletedRowsSession);
      trackMocks.getRecentOrdersForSession.mockResolvedValue([]);

      const pageElement = await TrackPage();
      const { container } = render(pageElement);

      expect(trackMocks.getRecentOrdersForSession).toHaveBeenCalledTimes(1);
      expect(navMocks.redirect).not.toHaveBeenCalled();

      expect(screen.queryByRole('heading', { name: /Recent Orders/i })).toBeNull();
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
        'No orders to track yet',
      );
      // Button-first: the phone step is not rendered until "Find my orders" is tapped.
      expect(screen.getByRole('button', { name: /find my orders/i })).toBeInTheDocument();
      expect(container.querySelectorAll('input')).toHaveLength(0);
      expect(container.querySelectorAll('button')).toHaveLength(1);
      expect(container.querySelector('form')).toBeNull();
    });
  });

  describe('flag-off empty state', () => {
    it('renders zero inputs, buttons, or forms in the empty state', async () => {
      authMocks.verifyCustomerSession.mockResolvedValue({
        success: false,
        error: 'Unauthorized',
      });

      const pageElement = await TrackPage();
      const { container } = render(pageElement);

      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
        'No orders to track yet',
      );
      expect(screen.getByText(/device you ordered from/i)).toBeInTheDocument();
      expectNoFormControls(container);
    });
  });

  describe('flag-on recovery state', () => {
    it('no session → zero inputs until "Find my orders" is tapped', async () => {
      process.env.RECOVERY_OTP_ENABLED = 'true';
      authMocks.verifyCustomerSession.mockResolvedValue({
        success: false,
        error: 'Unauthorized',
      });

      const pageElement = await TrackPage();
      const { container } = render(pageElement);

      expect(screen.getByRole('button', { name: /find my orders/i })).toBeInTheDocument();
      // Button-first: no phone field, form, or extra controls until tapped.
      expect(container.querySelectorAll('input')).toHaveLength(0);
      expect(container.querySelectorAll('button')).toHaveLength(1);
      expect(container.querySelector('form')).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: /find my orders/i }));

      const phoneInput = screen.getByLabelText(/phone number/i) as HTMLInputElement;
      expect(phoneInput).toHaveAttribute('type', 'tel');
      expect(container.querySelector('form')).not.toBeNull();
      // Opening the phone step still sends nothing.
      expect(trackMocks.getRecentOrdersForSession).not.toHaveBeenCalled();
    });

    it('orders present → Recent Orders, no recovery prompt, no phone input', async () => {
      process.env.RECOVERY_OTP_ENABLED = 'true';
      authMocks.verifyCustomerSession.mockResolvedValue({
        success: true,
        session: {
          phone: '',
          orderIds: ['11111111-1111-1111-1111-111111111111'],
          phoneVerified: false,
        },
      });
      trackMocks.getRecentOrdersForSession.mockResolvedValue([LIVE_ORDER]);

      const pageElement = await TrackPage();
      const { container } = render(pageElement);

      expect(screen.getByRole('heading', { name: /Recent Orders/i })).toBeInTheDocument();
      expect(await screen.findByText('#GO-1234')).toBeInTheDocument();
      expect(screen.getByText(/preparing/i)).toBeInTheDocument();
      expect(screen.getByText(/Rs 450/)).toBeInTheDocument();

      expect(screen.queryByRole('button', { name: /find my orders/i })).toBeNull();
      expect(screen.queryByText(/can't see your order\?/i)).toBeNull();
      expect(container.querySelectorAll('input')).toHaveLength(0);
    });
  });

  describe('existing empty-state behaviour', () => {
    it('no session → empty state h1 "No orders to track yet", Browse Menu link to /, session-only guidance, no inputs', async () => {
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

      expect(screen.getByText(/device you ordered from/i)).toBeInTheDocument();
      expect(container.querySelectorAll('input').length).toBe(0);
    });

    it('session { phone: "", orderIds: [] } → empty + session-only guidance, no redirect, action not called', async () => {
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
      expect(screen.getByText(/device you ordered from/i)).toBeInTheDocument();
      expect(container.querySelectorAll('input').length).toBe(0);
    });

    it('no auth-leak copy in rendered text', async () => {
      authMocks.verifyCustomerSession.mockResolvedValue({
        success: false,
        error: 'Unauthorized',
      });

      const pageElement = await TrackPage();
      const { container } = render(pageElement);

      // ensure the recovery guidance is mounted before reading text
      expect(screen.getByText(/device you ordered from/i)).toBeInTheDocument();

      expect(container.textContent).not.toMatch(/unauthorized|session|cookie|jwt|token|login|missing/i);
    });
  });
});
