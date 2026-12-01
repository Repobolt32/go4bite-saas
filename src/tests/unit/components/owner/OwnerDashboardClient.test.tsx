import { render, act, screen } from '@testing-library/react';
import OwnerDashboardClient from '@/components/owner/OwnerDashboardClient';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getBatchRecommendations, getLostBatchAlerts, getOrdersForOwner } from '@/app/actions/ownerActions';
import { toOrderRecord } from '@/types/orders';
import type { OrderRow } from '@/types/orders';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({ push: vi.fn() }),
}));

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/app/actions/ownerActions', () => ({
  acceptOrder: vi.fn(),
  markFoodReady: vi.fn(),
  dispatchOrder: vi.fn(),
  markDeliveredByOwner: vi.fn(),
  toggleOnlineStatus: vi.fn(),
  getOrdersForOwner: vi.fn(() => Promise.resolve({ success: true, data: [] })),
  getBatchRecommendations: vi.fn(() => Promise.resolve({ success: true, data: [] })),
  getLostBatchAlerts: vi.fn(() => Promise.resolve({ success: true, data: [] })),
  combineAndDispatch: vi.fn(),
  combineHeldPair: vi.fn(),
  bookForRapido: vi.fn(),
  unbookRapido: vi.fn(),
  getRiderInfoById: vi.fn(() => Promise.resolve(null)),
  getWeeklyRiderPayouts: vi.fn(() => Promise.resolve({ success: true, data: [] })),
}));

const staleOrderRow = {
  id: '00000000-0000-0000-0000-000000000001',
  friendly_id: '#1001',
  customer_name: 'Stale Customer',
  customer_phone: '9876543210',
  delivery_address: '123 Test St',
  order_status: 'confirmed',
  payment_status: 'pending',
  payment_method: 'cod',
  total_amount: 500,
  items: [{ name: 'Test Item', quantity: 1, price: 500 }],
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
} as unknown as OrderRow;

describe('OwnerDashboardClient poll gate (F1)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.mocked(getOrdersForOwner).mockResolvedValue({ success: true, data: [] });
    vi.mocked(getBatchRecommendations).mockResolvedValue({ success: true, data: [] });
    vi.mocked(getLostBatchAlerts).mockResolvedValue({ success: true, data: [] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not call billable refreshers on ticks while document.hidden', async () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);

    render(<OwnerDashboardClient initialOrders={[]} initialOnlineStatus={true} />);

    // Mount-time calls already happened (ungated by design); ticks must add none.
    const recBefore = vi.mocked(getBatchRecommendations).mock.calls.length;
    const alertsBefore = vi.mocked(getLostBatchAlerts).mock.calls.length;

    await act(async () => { vi.advanceTimersByTime(15000); });
    await act(async () => { vi.advanceTimersByTime(15000); });

    expect(vi.mocked(getBatchRecommendations).mock.calls.length).toBe(recBefore);
    expect(vi.mocked(getLostBatchAlerts).mock.calls.length).toBe(alertsBefore);
  });

  it('refreshes immediately when the tab becomes visible again', async () => {
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });

    render(<OwnerDashboardClient initialOrders={[]} initialOnlineStatus={true} />);

    // Mount-time calls are expected; only the resume path is under test here.
    vi.clearAllMocks();

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(getBatchRecommendations).toHaveBeenCalled();
    expect(getLostBatchAlerts).toHaveBeenCalled();
  });

  it('drops a pending row accepted elsewhere when the tab becomes visible', async () => {
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    vi.mocked(getOrdersForOwner).mockResolvedValue({
      success: true,
      data: [{ ...staleOrderRow, order_status: 'preparing' }],
    });

    render(
      <OwnerDashboardClient
        initialOrders={[toOrderRecord(staleOrderRow)]}
        initialOnlineStatus={true}
      />,
    );

    expect(screen.getByRole('button', { name: /accept/i })).toBeInTheDocument();

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(screen.queryByRole('button', { name: /accept/i })).not.toBeInTheDocument();
  });
});
