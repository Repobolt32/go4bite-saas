import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import React from 'react';
import OrderTracker from '@/components/OrderTracker';

const mocks = vi.hoisted(() => ({
  mockChannel: vi.fn(),
  mockRemoveChannel: vi.fn(),
  mockGetRiderLocationForOrder: vi.fn().mockResolvedValue({
    riderId: '11111111-1111-1111-1111-111111111111',
    location: { lat: 24.7803, lng: 85.0071 },
    locationTs: '2026-10-12T11:00:00Z',
  }),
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

vi.mock('@/app/actions/trackActions', () => ({
  getRiderLocationForOrder: mocks.mockGetRiderLocationForOrder,
}));

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }: React.HTMLProps<HTMLDivElement>) => <div {...props}>{children}</div>,
    button: ({ children, ...props }: React.HTMLProps<HTMLButtonElement>) => <button {...props}>{children}</button>,
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

describe('OrderTracker Clock Skew (RUN-02)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.mockChannel.mockReturnValue({
      on: vi.fn().mockReturnThis(),
      subscribe: vi.fn(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('should adjust remaining cancellation time when client clock is skewed (serverNow is provided)', () => {
    const createdAt = new Date('2026-08-10T12:00:00.000Z').toISOString();
    // Simulate server time being 2026-08-10T12:00:10.000Z (10 seconds elapsed since creation)
    const serverNow = new Date('2026-08-10T12:00:10.000Z').toISOString();
    
    // Set client clock to match creation time (i.e. client is 10 seconds behind server)
    const clientTime = new Date('2026-08-10T12:00:00.000Z');
    vi.setSystemTime(clientTime);

    // If no skew adjustment, elapsed would be clientTime - createdAt = 0s. Remaining = 30s.
    // With skew adjustment, offset is serverNow - clientTime = 10s.
    // getServerTime() = clientTime + 10s = serverNow.
    // elapsed = serverNow - createdAt = 10s. Remaining = 30s - 10s = 20s.

    render(
      <OrderTracker
        orderId="test-order-id"
        initialStatus="confirmed"
        createdAt={createdAt}
        serverNow={serverNow}
        onCancel={vi.fn()}
      />
    );

    // Verify cancellation warning text indicates 20s remaining instead of 30s
    expect(screen.getByText(/Need to cancel\? \(20s remaining\)/)).toBeDefined();
  });

  it('should fallback to client clock when serverNow is not provided', () => {
    const createdAt = new Date('2026-08-10T12:00:00.000Z').toISOString();
    
    // Set client clock to 10 seconds after creation time
    const clientTime = new Date('2026-08-10T12:00:10.000Z');
    vi.setSystemTime(clientTime);

    render(
      <OrderTracker
        orderId="test-order-id"
        initialStatus="confirmed"
        createdAt={createdAt}
        onCancel={vi.fn()}
      />
    );

    // Remaining should be 30s - 10s = 20s
    expect(screen.getByText(/Need to cancel\? \(20s remaining\)/)).toBeDefined();
  });
});
