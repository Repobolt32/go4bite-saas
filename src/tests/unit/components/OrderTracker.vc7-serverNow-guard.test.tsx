import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import React from 'react';

const mockRestaurant = vi.hoisted(() => ({
  name: 'Resto',
  phone: '+919999988888',
}));

vi.mock('../../config/restaurant', () => ({
  restaurant: mockRestaurant,
}));

const mocks = vi.hoisted(() => ({
  mockChannel: vi.fn(),
  mockRemoveChannel: vi.fn(),
  mockGetRiderLocationForOrder: vi.fn(),
}));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    channel: mocks.mockChannel,
    removeChannel: mocks.mockRemoveChannel,
  },
}));

vi.mock('@/lib/distance', () => ({
  calculateETA: vi.fn().mockReturnValue(15),
}));

vi.mock('@/components/LiveRiderMap', () => ({
  default: () => <div data-testid="mock-live-rider-map">Map</div>,
}));

vi.mock('@/app/actions/trackActions', () => ({
  getRiderLocationForOrder: (...args: unknown[]) => mocks.mockGetRiderLocationForOrder(...args),
}));

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }: React.HTMLProps<HTMLDivElement>) => <div {...props}>{children}</div>,
    button: ({ children, ...props }: React.HTMLProps<HTMLButtonElement>) => <button {...props}>{children}</button>,
    span: ({ children, ...props }: React.HTMLProps<HTMLSpanElement>) => <span {...props}>{children}</span>,
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import OrderTracker from '@/components/OrderTracker';

describe('VC7 — serverNow refresh failure never falls back to client clock (GUARD, covers P1)', () => {
  const SERVER_T0 = new Date('2026-10-12T12:00:00.000Z').getTime();
  // Client clock is 10 minutes behind server clock
  const CLIENT_T0 = SERVER_T0 - 10 * 60 * 1000;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(CLIENT_T0);
    mocks.mockChannel.mockReturnValue({
      on: vi.fn().mockReturnThis(),
      subscribe: vi.fn(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('retains last clock offset and badge text when serverNow becomes undefined on refresh', async () => {
    // Rider fix arrived at server time SERVER_T0 - 3 min
    const fixTs = new Date(SERVER_T0 - 3 * 60 * 1000).toISOString();
    mocks.mockGetRiderLocationForOrder.mockResolvedValue({
      success: true,
      riderId: 'rider-1',
      location: { lat: 24.78, lng: 85.01 },
      locationTs: fixTs,
    });

    const { rerender } = render(
      <OrderTracker
        orderId="33333333-3333-3333-3333-333333333333"
        initialStatus="out_for_delivery"
        orderLat={24.79}
        orderLng={85.02}
        serverNow={new Date(SERVER_T0).toISOString()}
        createdAt={new Date(SERVER_T0 - 15 * 60 * 1000).toISOString()}
      />
    );

    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(1000);
    });

    // Badge should show 3 min ago (computed with server offset: (CLIENT_T0 + offset) - fixTs = 3 min)
    // If client clock were used with 0 offset: CLIENT_T0 - fixTs would be negative / 0, so badge would be absent!
    const badge = screen.getByTestId('rider-fix-age');
    expect(badge.textContent).toBe('Location updated 3 min ago');

    // Re-render with serverNow = undefined (simulating a failed poll/refresh)
    rerender(
      <OrderTracker
        orderId="33333333-3333-3333-3333-333333333333"
        initialStatus="out_for_delivery"
        orderLat={24.79}
        orderLng={85.02}
        serverNow={undefined as unknown as string}
        createdAt={new Date(SERVER_T0 - 15 * 60 * 1000).toISOString()}
      />
    );

    await act(async () => {
      vi.advanceTimersByTime(1000);
    });

    // Offset must NOT fall back to 0; badge text must remain unchanged
    const badgeAfter = screen.getByTestId('rider-fix-age');
    expect(badgeAfter.textContent).toBe('Location updated 3 min ago');
  });
});
