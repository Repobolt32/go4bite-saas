import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  mockChannel: vi.fn(),
  mockOn: vi.fn(),
  mockSubscribe: vi.fn(),
  mockRemoveChannel: vi.fn(),
  mockFetch: vi.fn(),
}));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    channel: mocks.mockChannel,
    removeChannel: mocks.mockRemoveChannel,
  },
}));

vi.mock('framer-motion', () => ({
  motion: {
    div: 'div',
    button: 'button',
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('@/app/actions/ownerActions', () => ({
  acceptOrder: vi.fn().mockResolvedValue({ success: true }),
  markFoodReady: vi.fn().mockResolvedValue({ success: true }),
  dispatchOrder: vi.fn().mockResolvedValue({ success: true }),
  toggleOnlineStatus: vi.fn().mockResolvedValue({ success: true, data: { online_status: true } }),
  getRestaurantSettings: vi.fn().mockResolvedValue({
    success: true,
    data: { online_status: true, prep_time_minutes: 20, auto_reject_minutes: 5 },
  }),
  getWeeklyRiderPayouts: vi.fn().mockResolvedValue([]),
  combineAndDispatch: vi.fn(),
  combineHeldPair: vi.fn(),
  getRiderInfoById: vi.fn().mockResolvedValue({ name: 'Rider X', phone: '9999999999' }),
}));

vi.mock('@/app/actions/usageActions', () => ({
  getMonthlyUsage: vi.fn().mockResolvedValue({ success: false }),
}));

import OwnerDashboardClient from '@/components/owner/OwnerDashboardClient';
import { toOrderRecord, type OrderRow } from '@/types/orders';

const ORDER_A_ID = '11111111-2222-3333-4444-555555555555';
const ORDER_B_ID = '22222222-3333-4444-5555-666666666666';
const RIDER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

function heldSoloRow(overrides: Record<string, unknown>): OrderRow {
  return {
    id: ORDER_A_ID,
    friendly_id: '#GR-1001',
    customer_name: 'Held Customer',
    customer_phone: '9876543210',
    delivery_address: '123 Test St',
    order_status: 'preparing',
    payment_status: 'paid',
    payment_method: 'online',
    total_amount: 500,
    items: [{ name: 'Test Item', quantity: 2, price: 250 }],
    created_at: '2026-05-19T10:00:00Z',
    updated_at: '2026-05-19T10:00:00Z',
    batch_id: null,
    delivery_coordinates: null,
    distance_km: 1.5,
    duration_seconds: null,
    eta_last_updated: null,
    eta_minutes: null,
    lat: 24.8,
    lng: 85.02,
    latest_lat: null,
    latest_lng: null,
    last_location_timestamp: null,
    razorpay_order_id: null,
    razorpay_payment_id: null,
    rider_id: RIDER_ID,
    rider_phone: '9999999999',
    rider_accepted_at: null,
    rider_earning: null,
    rider_started_at: null,
    tracking_url: null,
    delivered_at: null,
    accepted_at: null,
    prep_deadline: null,
    food_ready_at: null,
    ...overrides,
  } as unknown as OrderRow;
}

const mergeAlert = {
  kind: 'merge',
  riderId: RIDER_ID,
  riderName: 'Rider X',
  orderAId: ORDER_A_ID,
  orderBId: ORDER_B_ID,
  angularDiffDeg: 12,
  tripKm: 2.0,
  soloA: 34,
  soloB: 39,
  tripEarning: 65,
};

let snapshotAlerts: unknown[] = [];

describe('OwnerDashboardClient lost-batch alerts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    snapshotAlerts = [];
    mocks.mockChannel.mockReturnValue({
      on: mocks.mockOn.mockReturnThis(),
      subscribe: mocks.mockSubscribe,
    });
    mocks.mockFetch.mockImplementation(async (url: string) => {
      const u = String(url);
      if (u === '/api/admin/lost-batch-alerts') {
        return { ok: true, status: 200, json: async () => ({ success: true, data: snapshotAlerts }) };
      }
      if (u.startsWith('/api/admin/dashboard-snapshot')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { penaltyCandidates: [], usage: null },
          }),
        };
      }
      if (u.startsWith('/api/admin/orders/') && u.endsWith('/pickup-code')) {
        return { ok: true, status: 200, json: async () => ({ success: true, data: { code: null } }) };
      }
      if (u.startsWith('/api/admin/riders/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: { name: 'Rider X', phone: '9999999999', is_online: true } }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) };
    });
    vi.stubGlobal('fetch', mocks.mockFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('loads lost-batch alerts from the advisory GET endpoint', async () => {
    snapshotAlerts = [mergeAlert];
    const orders = [
      toOrderRecord(heldSoloRow({})),
      toOrderRecord(heldSoloRow({ id: ORDER_B_ID, friendly_id: '#GR-1002', order_status: 'ready' })),
    ];
    render(<OwnerDashboardClient initialOrders={orders} initialOnlineStatus={true} />);

    expect(await screen.findByText(/Solo ₹34\+₹39 → Trip ₹65/)).toBeDefined();
    expect(mocks.mockFetch).toHaveBeenCalled();
    const alertCall = mocks.mockFetch.mock.calls.find(
      ([url]) => String(url) === '/api/admin/lost-batch-alerts',
    );
    expect(alertCall).toBeDefined();
    expect(alertCall![1]).toEqual(
      expect.objectContaining({ cache: 'no-store', signal: expect.any(AbortSignal) }),
    );
  });

  it('shows no merge banner when there are no alerts', async () => {
    const orders = [toOrderRecord(heldSoloRow({}))];
    render(<OwnerDashboardClient initialOrders={orders} initialOnlineStatus={true} />);

    await screen.findByText('Held Customer');
    expect(screen.queryByText(/Solo ₹/)).toBeNull();
  });
});
