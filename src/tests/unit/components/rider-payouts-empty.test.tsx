import React from 'react';
import { render, screen, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('@/app/actions/ownerActions', () => ({
  getWeeklyRiderPayouts: vi.fn(() => Promise.resolve({ success: true, data: [] })),
}));

vi.mock('@/app/actions/settlementActions', () => ({
  settleWeeklyPayout: vi.fn(),
}));

vi.mock('@/lib/weekRange', () => ({
  getCurrentWeekRange: () => ({ weekStart: '2026-09-21', weekEnd: '2026-09-27' }),
}));

import RiderPayoutsPanel from '@/components/owner/RiderPayoutsPanel';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('RiderPayoutsPanel empty state', () => {
  it('explains which orders count when the table is empty', async () => {
    render(<RiderPayoutsPanel />);

    expect(await screen.findByText(/No rider payouts this week/i)).toBeInTheDocument();
    expect(screen.getByText(/delivered by an assigned rider this week/i)).toBeInTheDocument();
    expect(screen.getByText(/Self-dispatched and Rapido orders have no rider payout/i)).toBeInTheDocument();
  });
});
