import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  mockChannel: vi.fn(),
  mockOn: vi.fn(),
  mockSubscribe: vi.fn(),
  mockRemoveChannel: vi.fn(),
  mockGetOrdersForOwner: vi.fn(),
  mockGetBatchRecommendations: vi.fn(),
  mockGetLostBatchAlerts: vi.fn(),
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
  getOrdersForOwner: mocks.mockGetOrdersForOwner,
  getBatchRecommendations: mocks.mockGetBatchRecommendations,
  combineAndDispatch: vi.fn(),
  getLostBatchAlerts: mocks.mockGetLostBatchAlerts,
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
  ownerSaving: 8,
};

describe('OwnerDashboardClient lost-batch alerts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockChannel.mockReturnValue({
      on: mocks.mockOn.mockReturnThis(),
      subscribe: mocks.mockSubscribe,
    });
    mocks.mockGetBatchRecommendations.mockResolvedValue({ success: true, data: [] });
    mocks.mockGetLostBatchAlerts.mockResolvedValue({ success: true, data: [mergeAlert] });
  });

  it('polls lost-batch alerts separately from combine recommendations', async () => {
    const orders = [
      toOrderRecord(heldSoloRow({})),
      toOrderRecord(heldSoloRow({ id: ORDER_B_ID, friendly_id: '#GR-1002', order_status: 'ready' })),
    ];
    render(<OwnerDashboardClient initialOrders={orders} initialOnlineStatus={true} />);

    expect(await screen.findByText(/Both stops already with Rider X/)).toBeDefined();
    expect(mocks.mockGetLostBatchAlerts).toHaveBeenCalled();
    expect(mocks.mockGetBatchRecommendations).toHaveBeenCalled();
  });

  it('shows no merge banner when there are no alerts', async () => {
    mocks.mockGetLostBatchAlerts.mockResolvedValue({ success: true, data: [] });
    const orders = [toOrderRecord(heldSoloRow({}))];
    render(<OwnerDashboardClient initialOrders={orders} initialOnlineStatus={true} />);

    await screen.findByText('Held Customer');
    expect(screen.queryByText(/Both stops already with/)).toBeNull();
  });
});
