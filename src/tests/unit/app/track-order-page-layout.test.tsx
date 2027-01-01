import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { OrderRecord } from '@/types/orders';

const mocks = vi.hoisted(() => ({
  getOrderTrackingData: vi.fn(),
  getRiderLocationForOrder: vi.fn(),
}));

vi.mock('@/app/actions/trackActions', () => ({
  getOrderTrackingData: mocks.getOrderTrackingData,
  getRiderLocationForOrder: mocks.getRiderLocationForOrder,
  verifyCustomerSession: vi.fn(),
}));

vi.mock('@/app/actions/orderActions', () => ({
  cancelOrder: vi.fn(),
  sendHelpMessage: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useParams: () => ({ id: 'order-1' }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/track/order/order-1',
}));

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: ReactNode; href?: string; className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
}));

vi.mock('framer-motion', () => ({
  motion: new Proxy(
    {},
    {
      get: () =>
        ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) =>
          <div {...rest}>{children}</div>,
    },
  ),
  AnimatePresence: ({ children }: { children?: ReactNode }) => <>{children}</>,
  useDragControls: () => ({ start: vi.fn() }),
}));

vi.mock('@/lib/googleMapsLoader', () => ({ loadGoogleMaps: vi.fn().mockResolvedValue(undefined) }));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    channel: vi.fn(() => ({ on: vi.fn(), subscribe: vi.fn(() => ({ unsubscribe: vi.fn() })) })),
    removeChannel: vi.fn(),
  },
}));

vi.mock('../../../../config/restaurant', () => ({
  restaurant: { name: 'Resto', phone: '+919999988888' },
}));

import SingleOrderPage from '@/app/track/order/[id]/page';

const baseOrder = {
  id: 'order-1',
  friendly_id: 'GO-1234',
  customer_name: 'Test Customer',
  customer_phone: '9111100000',
  delivery_address: 'Test Street, Test City',
  items: [{ name: 'Paneer Roll', price_at_order: 120, price: 120, quantity: 2 }],
  total_amount: 240,
  delivery_fee: 40,
  discount_amount: 0,
  payment_method: 'cod',
  payment_status: 'pending',
  order_status: 'confirmed',
  lat: 24.8,
  lng: 85.02,
  distance_km: 3.2,
  duration_seconds: 600,
  eta_minutes: null,
  created_at: new Date().toISOString(),
  accepted_at: null,
  prep_deadline: null,
  food_ready_at: null,
  rider_id: null,
  rider_phone: null,
  rider_accepted_at: null,
  rider_started_at: null,
  delivered_at: null,
  cancelled_by: null,
  cancel_reason: null,
  customer_help_message: null,
  refund_status: null,
  tracking_url: null,
  latest_lat: null,
  latest_lng: null,
  rapido_booked_at: null,
  route_polyline: null,
} as unknown as OrderRecord;

describe('Track order page — map background + sheet layout', () => {
  beforeEach(() => {
    mocks.getRiderLocationForOrder.mockResolvedValue({ success: false });
    mocks.getOrderTrackingData.mockResolvedValue({
      success: true,
      order: baseOrder,
      serverNow: new Date().toISOString(),
      riderLocation: null,
    });
  });

  it('renders the fixed map background layer, the sheet, and the floating header contract', async () => {
    await act(async () => {
      render(<SingleOrderPage />);
    });

    await vi.waitFor(() => expect(screen.getByTestId('tracker-map-bg')).toBeInTheDocument());
    expect(screen.getByTestId('tracker-sheet')).toBeInTheDocument();
    expect(document.getElementById('tracker-map-bg')).toBeTruthy();
    const statusHeading = screen.getByTestId('order-status-heading');
    expect(statusHeading.textContent).toBe('confirmed');
    expect(statusHeading.closest('header')).not.toBeNull();
    expect(screen.queryByLabelText('Track Order')).not.toBeInTheDocument();
    expect(screen.getByText('Back to List')).toBeInTheDocument();
    expect(screen.getByText('#GO-1234')).toBeInTheDocument();
    expect(screen.getByTestId('tracker-step-confirmed').getAttribute('data-step-status')).toBe('current');
    expect(screen.getByText('Order Summary')).toBeInTheDocument();
    expect(screen.getByText('Test Street, Test City')).toBeInTheDocument();
  });

  it('surfaces an updated status in the header without the Track Order action', async () => {
    mocks.getOrderTrackingData.mockResolvedValue({
      success: true,
      order: { ...baseOrder, order_status: 'out_for_delivery' },
      serverNow: new Date().toISOString(),
      riderLocation: null,
    });

    await act(async () => {
      render(<SingleOrderPage />);
    });

    const statusHeading = await screen.findByTestId('order-status-heading');
    expect(statusHeading.textContent).toBe('out for delivery');
    expect(statusHeading.closest('header')).not.toBeNull();
    expect(screen.queryByLabelText('Track Order')).not.toBeInTheDocument();
  });

  it('GST-16: renders stored GST row when tax_amount > 0', async () => {
    mocks.getOrderTrackingData.mockResolvedValue({
      success: true,
      order: { ...baseOrder, tax_amount: 16, tax_rate: 5, total_amount: 381 },
      serverNow: new Date().toISOString(),
      riderLocation: null,
    });

    await act(async () => {
      render(<SingleOrderPage />);
    });

    const gstRow = await screen.findByTestId('tracking-gst-row');
    expect(gstRow).toBeInTheDocument();
    expect(gstRow.textContent).toContain('GST (5%)');
    expect(gstRow.textContent).toContain('Rs 16.00');
    expect(screen.getByText('Rs 381')).toBeInTheDocument();
  });

  it('GST-17: does not render GST row for legacy order with tax_amount = 0', async () => {
    mocks.getOrderTrackingData.mockResolvedValue({
      success: true,
      order: { ...baseOrder, tax_amount: 0, tax_rate: 0, total_amount: 280 },
      serverNow: new Date().toISOString(),
      riderLocation: null,
    });

    await act(async () => {
      render(<SingleOrderPage />);
    });

    await screen.findByText('Order Summary');
    expect(screen.queryByTestId('tracking-gst-row')).not.toBeInTheDocument();
  });

  it('stops polling once the order reaches a terminal status', async () => {
    vi.useFakeTimers();
    try {
      mocks.getOrderTrackingData.mockResolvedValue({
        success: true,
        order: { ...baseOrder, order_status: 'delivered' },
        serverNow: new Date().toISOString(),
        riderLocation: null,
      });

      await act(async () => { render(<SingleOrderPage />); });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      const callsAfterLoad = mocks.getOrderTrackingData.mock.calls.length;

      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });

      expect(mocks.getOrderTrackingData.mock.calls.length).toBe(callsAfterLoad);
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders a safe fallback when a legacy order has no friendly id', async () => {
    mocks.getOrderTrackingData.mockResolvedValue({
      success: true,
      order: { ...baseOrder, friendly_id: null },
      serverNow: new Date().toISOString(),
      riderLocation: null,
    });

    await act(async () => {
      render(<SingleOrderPage />);
    });

    expect(await screen.findByText('#order-1')).toBeInTheDocument();
  });

  it('renders dedicated Delivered layout without map background and supports View Bill toggle', async () => {
    mocks.getOrderTrackingData.mockResolvedValue({
      success: true,
      order: {
        ...baseOrder,
        order_status: 'delivered',
        delivered_at: '2026-12-07T15:12:00.000Z',
        tax_amount: 27,
        tax_rate: 5,
        total_amount: 307,
      },
      riderName: 'Ravi K.',
      serverNow: new Date().toISOString(),
      riderLocation: null,
    });

    const { fireEvent } = await import('@testing-library/react');
    await act(async () => {
      render(<SingleOrderPage />);
    });

    expect(await screen.findByText(/Delivered by Ravi K\./i)).toBeInTheDocument();
    expect(screen.queryByTestId('tracker-map-bg')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tracker-sheet')).not.toBeInTheDocument();

    expect(screen.getByRole('button', { name: /Rate Your Order/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Need Help\?/i })).toBeInTheDocument();

    const viewBillBtn = screen.getByRole('button', { name: /View Bill/i });
    fireEvent.click(viewBillBtn);
    expect(await screen.findByTestId('tracking-gst-row')).toBeInTheDocument();
  });
});
