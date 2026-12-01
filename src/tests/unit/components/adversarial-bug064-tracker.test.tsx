import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import React from 'react';

const mockRestaurant = vi.hoisted(() => ({ name: 'Resto', phone: '+919999988888' }));
vi.mock('../../config/restaurant', () => ({ restaurant: mockRestaurant }));

const mocks = vi.hoisted(() => ({
  mockChannel: vi.fn(),
  mockRemoveChannel: vi.fn(),
  mockGetRiderLocationForOrder: vi.fn(),
}));

vi.mock('@/lib/supabase', () => ({
  supabase: { channel: mocks.mockChannel, removeChannel: mocks.mockRemoveChannel },
}));
vi.mock('@/lib/distance', () => ({ calculateETA: vi.fn().mockReturnValue(15) }));
vi.mock('@/components/LiveRiderMap', () => ({ default: () => <div data-testid="mock-live-rider-map">Map</div> }));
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

const T0 = new Date('2026-10-12T12:00:00.000Z').getTime();

function renderTracker(serverNow: string | null, fixOffsetMs: number) {
  return render(
    <OrderTracker
      orderId="44444444-4444-4444-4444-444444444444"
      initialStatus="out_for_delivery"
      orderLat={24.79}
      orderLng={85.02}
      serverNow={serverNow}
      createdAt={new Date(T0 - 15 * 60 * 1000).toISOString()}
      riderLocationProp={{ lat: 24.78, lng: 85.01 }}
      locationTsProp={new Date(T0 + fixOffsetMs).toISOString()}
      disableInternalPolling={true}
    />
  );
}

// BUG-064 follow-up — ideal behavior: freshness detection must be robust to a
// corrupt/absent serverNow. A malformed clock anchor must be ignored (offset
// retained), NOT turn the age calculation into NaN and silently hide the badge.
describe('BUG-064 — freshness detection is robust to a bad clock anchor', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    mocks.mockChannel.mockReturnValue({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('shows the badge for a 5-min-old fix with a valid serverNow', async () => {
    renderTracker(new Date(T0).toISOString(), -5 * 60 * 1000);
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByTestId('rider-fix-age')?.textContent).toBe('Location updated 5 min ago');
  });

  it('ignores a malformed serverNow and still reports the true age (no silent NaN-disable)', async () => {
    renderTracker('not-a-date', -5 * 60 * 1000);
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByTestId('rider-fix-age')?.textContent).toBe('Location updated 5 min ago');
    fireEvent.click(screen.getByTestId('show-map-button'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId('mock-live-rider-map')).toBeDefined();
  });

  it('treats serverNow=null as offset 0 and still reports the true age', async () => {
    renderTracker(null, -5 * 60 * 1000);
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByTestId('rider-fix-age')?.textContent).toBe('Location updated 5 min ago');
  });

  it('hides the badge for a fresh fix', async () => {
    renderTracker(new Date(T0).toISOString(), -10 * 1000);
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByTestId('rider-fix-age')).toBeNull();
  });
});
