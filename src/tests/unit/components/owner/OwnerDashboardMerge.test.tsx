import { render, act, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { toOrderRecord, type OrderRow } from '@/types/orders';

const mocks = vi.hoisted(() => ({
  getOrdersForOwner: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({ push: vi.fn() }),
}));

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
    button: ({ children, ...props }: React.HTMLAttributes<HTMLButtonElement>) => <button {...props}>{children}</button>,
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/lib/printing/client', () => ({
  printReceipt: vi.fn(),
  canPrint: () => false,
  PRINT_SKIPPED: 'PRINT_SKIPPED_NO_ELECTRON',
}));

vi.mock('@/app/actions/usageActions', () => ({
  getMonthlyUsage: vi.fn().mockResolvedValue({ success: false }),
}));

vi.mock('@/app/actions/ownerActions', () => ({
  acceptOrder: vi.fn(),
  markFoodReady: vi.fn(),
  dispatchOrder: vi.fn(),
  markDeliveredByOwner: vi.fn(),
  ownerConfirmDelivery: vi.fn(),
  toggleOnlineStatus: vi.fn(),
  getOrdersForOwner: mocks.getOrdersForOwner,
  getBatchRecommendations: vi.fn(() => Promise.resolve({ success: true, data: [] })),
  getLostBatchAlerts: vi.fn(() => Promise.resolve({ success: true, data: [] })),
  getPendingReturnOrderIds: vi.fn(() => Promise.resolve({ success: true, data: [] })),
  combineAndDispatch: vi.fn(),
  combineHeldPair: vi.fn(),
  bookForRapido: vi.fn(),
  unbookRapido: vi.fn(),
  getRiderInfoById: vi.fn(() => Promise.resolve(null)),
  getWeeklyRiderPayouts: vi.fn(() => Promise.resolve({ success: true, data: [] })),
}));

import OwnerDashboardClient from '@/components/owner/OwnerDashboardClient';

function makeOrder(overrides: Partial<OrderRow> = {}) {
  return toOrderRecord({
    id: '00000000-0000-0000-0000-000000000001',
    friendly_id: 'G4B-0001',
    customer_name: 'Customer One',
    customer_phone: '9876543210',
    delivery_address: '10 Main St',
    order_status: 'preparing',
    payment_status: 'paid',
    payment_method: 'online',
    total_amount: 320,
    items: [{ name: 'Paneer Roll', quantity: 1, price: 320 }],
    created_at: '2026-12-07T09:50:00.000Z',
    paid_at: '2026-12-07T09:50:05.000Z',
    updated_at: '2026-12-07T09:55:00.000Z',
    ...overrides,
  } as unknown as OrderRow);
}

describe('Ticket 08 — OwnerDashboardClient incremental cursor merge', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('passes updated_at cursor on polls and merges changed rows by id without dropping or duplicating orders', async () => {
    const order1 = makeOrder({
      id: '00000000-0000-0000-0000-000000000001',
      friendly_id: 'G4B-0001',
      customer_name: 'Alice Initial',
      order_status: 'preparing',
      created_at: '2026-12-07T09:51:00.000Z',
      updated_at: '2026-12-07T09:55:00.000Z',
    });
    const order2 = makeOrder({
      id: '00000000-0000-0000-0000-000000000002',
      friendly_id: 'G4B-0002',
      customer_name: 'Bob Steady',
      order_status: 'preparing',
      created_at: '2026-12-07T09:50:00.000Z',
      updated_at: '2026-12-07T09:54:00.000Z',
    });

    const order1Ready = {
      ...order1,
      order_status: 'ready',
      updated_at: '2026-12-07T10:00:00.000Z',
    };
    const order3New = makeOrder({
      id: '00000000-0000-0000-0000-000000000003',
      friendly_id: 'G4B-0003',
      customer_name: 'Charlie New',
      order_status: 'preparing',
      created_at: '2026-12-07T10:00:10.000Z',
      updated_at: '2026-12-07T10:00:10.000Z',
    });

    mocks.getOrdersForOwner
      .mockResolvedValueOnce({ success: true, data: [order1Ready] })
      .mockResolvedValueOnce({ success: true, data: [order3New] });

    render(<OwnerDashboardClient initialOrders={[order1, order2]} initialOnlineStatus={true} />);

    expect(screen.getByText('Alice Initial')).toBeInTheDocument();
    expect(screen.getByText('Bob Steady')).toBeInTheDocument();

    // Poll 1: updates order1 -> ready, keeps order2 untouched
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });

    expect(mocks.getOrdersForOwner).toHaveBeenCalledTimes(1);
    expect(typeof mocks.getOrdersForOwner.mock.calls[0][2]).toBe('string');
    expect(screen.getAllByText('Alice Initial')).toHaveLength(1);
    expect(screen.getByText('Bob Steady')).toBeInTheDocument();
    expect(screen.getByText('ready')).toBeInTheDocument();

    // Poll 2: cursor advanced past 10:00:00, adds order3 while keeping order1 & order2
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });

    expect(mocks.getOrdersForOwner).toHaveBeenCalledTimes(2);
    const firstCursor = Date.parse(mocks.getOrdersForOwner.mock.calls[0][2] as string);
    const secondCursor = Date.parse(mocks.getOrdersForOwner.mock.calls[1][2] as string);
    expect(secondCursor).toBeGreaterThan(firstCursor);

    expect(screen.getAllByText('Alice Initial')).toHaveLength(1);
    expect(screen.getByText('Bob Steady')).toBeInTheDocument();
    expect(screen.getByText('Charlie New')).toBeInTheDocument();
  });
});
