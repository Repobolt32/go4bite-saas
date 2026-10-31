import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import React from 'react';

const mocks = vi.hoisted(() => ({
  getOrderTrackingData: vi.fn(),
  cancelOrder: vi.fn(),
  sendHelpMessage: vi.fn(),
}));

vi.mock('@/app/actions/trackActions', () => ({
  getOrderTrackingData: (...args: unknown[]) => mocks.getOrderTrackingData(...args),
}));
vi.mock('@/app/actions/orderActions', () => ({
  cancelOrder: mocks.cancelOrder,
  sendHelpMessage: mocks.sendHelpMessage,
}));
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: '11111111-1111-1111-1111-111111111111' }),
}));
vi.mock('@/components/Header', () => ({ default: () => <div data-testid="header" /> }));
vi.mock('@/components/OrderTracker', () => ({ default: () => <div data-testid="tracker" /> }));
vi.mock('next/link', () => ({
  default: ({ children, ...props }: React.HTMLProps<HTMLAnchorElement>) => <a {...props}>{children}</a>,
}));
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

import SingleOrderPage from '@/app/track/order/[id]/page';

const SUCCESS = {
  success: true as const,
  order: {
    id: '11111111-1111-1111-1111-111111111111',
    order_status: 'out_for_delivery',
    items: [],
    friendly_id: '#1',
    total_amount: 100,
    payment_method: 'cod',
    customer_phone: '9000000000',
    delivery_address: 'x',
    created_at: new Date('2026-10-12T11:00:00Z').toISOString(),
  },
  serverNow: new Date('2026-10-12T12:00:00Z').toISOString(),
  riderLocation: null,
};

// BUG-064 follow-up — ideal behavior: `rate_limited` is transient and must be
// retried, never rendered as a terminal "Order Not Found".
describe('track order page — rate limiting is not terminal', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.getOrderTrackingData.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('keeps loading (never "Order Not Found") while the reader reports rate_limited', async () => {
    mocks.getOrderTrackingData.mockResolvedValue({ success: false, reason: 'rate_limited' });
    render(<SingleOrderPage />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(screen.queryByText(/Order Not Found/i)).toBeNull();
    expect(screen.queryByText(/Something went wrong/i)).toBeNull();
  });

  it('renders the tracker once a later poll succeeds', async () => {
    let calls = 0;
    mocks.getOrderTrackingData.mockImplementation(async () => {
      calls++;
      return calls <= 3 ? { success: false, reason: 'rate_limited' } : SUCCESS;
    });
    render(<SingleOrderPage />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12000);
    });
    expect(screen.getByTestId('tracker')).toBeDefined();
  });
});
