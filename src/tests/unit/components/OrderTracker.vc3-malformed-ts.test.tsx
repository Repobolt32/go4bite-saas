import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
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

describe('VC3 — Malformed locationTs keeps last known good age (covers P4)', () => {
  const T0 = new Date('2026-10-12T12:00:00.000Z').getTime();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    mocks.mockChannel.mockReturnValue({
      on: vi.fn().mockReturnThis(),
      subscribe: vi.fn(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('retains last valid fixTs when poll receives malformed locationTs, then resumes on valid ts', async () => {
    const tMinus3Min = new Date(T0 - 3 * 60 * 1000).toISOString();
    const tMinus4Min = new Date(T0 - 4 * 60 * 1000).toISOString();

    // Poll 1: valid locationTs 3 min ago
    mocks.mockGetRiderLocationForOrder.mockResolvedValueOnce({
      riderId: 'rider-1',
      location: { lat: 24.78, lng: 85.01 },
      locationTs: tMinus3Min,
    });

    render(
      <OrderTracker
        orderId="11111111-1111-1111-1111-111111111111"
        initialStatus="out_for_delivery"
        orderLat={24.79}
        orderLng={85.02}
        serverNow={new Date(T0).toISOString()}
        createdAt={new Date(T0 - 10 * 60 * 1000).toISOString()}
      />
    );

    // Let firstFetch resolve
    await act(async () => {
      await Promise.resolve();
    });

    // Advance 1s to trigger now tick in component
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });

    // Poll 1 assert: badge is present with "Location updated 3 min ago"
    const badge1 = screen.queryByTestId('rider-fix-age');
    expect(badge1).not.toBeNull();
    expect(badge1?.textContent).toBe('Location updated 3 min ago');

    // Poll 2: malformed timestamp "not-a-date"
    mocks.mockGetRiderLocationForOrder.mockResolvedValueOnce({
      riderId: 'rider-1',
      location: { lat: 24.78, lng: 85.01 },
      locationTs: 'not-a-date',
    });

    // Advance by 10s to fire poll interval
    await act(async () => {
      vi.advanceTimersByTime(10000);
      await Promise.resolve();
    });

    // Poll 2 assert: badge must STILL be present with the SAME text
    const badge2 = screen.queryByTestId('rider-fix-age');
    expect(badge2).not.toBeNull();
    expect(badge2?.textContent).toBe('Location updated 3 min ago');

    // Poll 3: valid timestamp again (4 min ago)
    mocks.mockGetRiderLocationForOrder.mockResolvedValueOnce({
      riderId: 'rider-1',
      location: { lat: 24.78, lng: 85.01 },
      locationTs: tMinus4Min,
    });

    await act(async () => {
      vi.advanceTimersByTime(10000);
      await Promise.resolve();
    });

    // Poll 3 assert: badge keeps updating
    const badge3 = screen.queryByTestId('rider-fix-age');
    expect(badge3).not.toBeNull();
    expect(badge3?.textContent).toBe('Location updated 4 min ago');
  });

  it('keeps badge hidden but renders marker when first-ever poll is malformed with no prior valid fix', async () => {
    mocks.mockGetRiderLocationForOrder.mockResolvedValueOnce({
      riderId: 'rider-1',
      location: { lat: 24.78, lng: 85.01 },
      locationTs: 'not-a-date',
    });

    render(
      <OrderTracker
        orderId="11111111-1111-1111-1111-111111111111"
        initialStatus="out_for_delivery"
        orderLat={24.79}
        orderLng={85.02}
        serverNow={new Date(T0).toISOString()}
        createdAt={new Date(T0 - 10 * 60 * 1000).toISOString()}
      />
    );

    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(1000);
    });

    // Badge is hidden (no prior valid fixTs)
    expect(screen.queryByTestId('rider-fix-age')).toBeNull();
    // Marker / map is still rendered
    fireEvent.click(screen.getByTestId('show-map-button'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId('mock-live-rider-map')).toBeDefined();
  });
});
