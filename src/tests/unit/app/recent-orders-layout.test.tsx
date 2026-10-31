import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { Suspense } from 'react';
import type { ReactNode } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const mocks = vi.hoisted(() => ({ getOrdersByPhone: vi.fn() }));

vi.mock('@/app/actions/trackActions', () => ({
  getOrdersByPhone: mocks.getOrdersByPhone,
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
    <a href={href} className={className}>{children}</a>
  ),
}));

import OrderListPage from '@/app/track/[phone]/page';

const order = {
  id: 'o-1',
  friendly_id: 'GO-1234',
  order_status: 'delivered',
  created_at: '2026-10-17T05:00:00Z',
  total_amount: 240,
  items: [{ name: 'Roll' }],
};

describe('recent orders list — header clearance', () => {
  beforeEach(() => {
    mocks.getOrdersByPhone.mockResolvedValue([order]);
  });

  it('renders the heading below the shared clearance and drops the bare p-6', async () => {
    await act(async () => {
      render(
        <Suspense fallback={<div>loading</div>}>
          <OrderListPage params={Promise.resolve({ phone: '9111100000' })} />
        </Suspense>,
      );
    });

    await screen.findByText('Recent Orders');
    const main = screen.getByRole('main');
    expect(main.className).toContain('customer-header-offset');
    expect(main.className).not.toContain('p-6');
    expect(await screen.findByText(/Rs 240/)).toBeInTheDocument();
  });

  it('defines a header clearance of at least 5rem', () => {
    const css = readFileSync(resolve('src/app/globals.css'), 'utf8');
    const match = css.match(/\.customer-header-offset\s*\{[^}]*padding-top:\s*([\d.]+)rem/s);
    expect(match).toBeTruthy();
    expect(Number(match![1])).toBeGreaterThanOrEqual(5);
  });
});
