import React from 'react';
import { restaurant } from '../../../../config/restaurant';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
    button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
      <button {...props}>{children}</button>
    ),
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/app/actions/ownerActions', () => ({
  getRiderInfoById: vi.fn().mockResolvedValue(null),
}));

import RapidoDispatch, {
  buildCustomerWaUrl,
  buildSelfWaUrl,
  buildTrackingWaUrl,
  buildMapsUrl,
} from '@/components/owner/RapidoDispatch';
import OrderCard from '@/components/owner/OrderCard';
import { toOrderRecord, type OrderRow } from '@/types/orders';

function createMockOrderRow(overrides: Partial<OrderRow> = {}): OrderRow {
  return {
    id: '11111111-2222-3333-4444-555555555555',
    friendly_id: '#GR-1001',
    customer_name: 'Jane Doe',
    customer_phone: '9876543210',
    delivery_address: '123 MG Road, Bengaluru',
    order_status: 'ready',
    payment_status: 'pending',
    payment_method: 'cod',
    total_amount: 450,
    items: [{ name: 'Masala Dosa', quantity: 2, price: 225 }],
    created_at: '2026-09-20T00:00:00Z',
    updated_at: '2026-09-20T00:00:00Z',
    batch_id: null,
    delivery_coordinates: null,
    distance_km: 2.5,
    duration_seconds: null,
    eta_last_updated: null,
    eta_minutes: null,
    lat: 12.9716,
    lng: 77.5946,
    latest_lat: null,
    latest_lng: null,
    last_location_timestamp: null,
    razorpay_order_id: null,
    razorpay_payment_id: null,
    rider_id: null,
    rider_phone: null,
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

describe('RapidoDispatch URL Builders [C2.3]', () => {
  it('buildMapsUrl returns valid Google Maps query URL', () => {
    const url = buildMapsUrl(12.9716, 77.5946);
    expect(url).toBe('https://maps.google.com/?q=12.9716,77.5946');
  });

  it('buildCustomerWaUrl builds encoded wa.me url with customer greeting', () => {
    const phone = '9876543210';
    const url = buildCustomerWaUrl(phone, 'Jane Doe');
    expect(url).toContain(`https://wa.me/91${phone}?text=`);

    const rawText = decodeURIComponent(url.split('text=')[1]);
    expect(rawText).toBe(
      `Hi Jane Doe! 🍱 Your ${restaurant.name} order is confirmed and on its way. We'll send you the delivery tracking link shortly!`
    );
  });

  it('buildSelfWaUrl includes coords and maps link when lat and lng are present', () => {
    const url = buildSelfWaUrl(
      '919999999999',
      '#GR-1001',
      'Jane Doe',
      '9876543210',
      '123 MG Road, Bengaluru',
      12.9716,
      77.5946,
      450
    );

    expect(url.startsWith('https://wa.me/919999999999?text=')).toBe(true);

    const rawText = decodeURIComponent(url.split('text=')[1]);
    expect(rawText).toContain('RAPIDO DROP 📦');
    expect(rawText).toContain('Order: #GR-1001 | ₹450 COD');
    expect(rawText).toContain('Customer: Jane Doe | 9876543210');
    expect(rawText).toContain('Address: 123 MG Road, Bengaluru');
    expect(rawText).toContain('\n📍 12.97160, 77.59460');
    expect(rawText).toContain('\nMaps: https://maps.google.com/?q=12.9716,77.5946');
  });

  it('buildSelfWaUrl omits coords and maps lines when lat or lng is null', () => {
    const url = buildSelfWaUrl(
      '919999999999',
      '#GR-1001',
      'Jane Doe',
      '9876543210',
      '123 MG Road, Bengaluru',
      null,
      null,
      450
    );

    const rawText = decodeURIComponent(url.split('text=')[1]);
    expect(rawText).toContain('RAPIDO DROP 📦');
    expect(rawText).toContain('Address: 123 MG Road, Bengaluru');
    expect(rawText).not.toContain('📍');
    expect(rawText).not.toContain('Maps:');
  });

  it('buildSelfWaUrl handles empty ownerPhone without throwing [C2.6]', () => {
    const url = buildSelfWaUrl('', '#GR-1001', 'Jane', '9876543210', '123 Street', null, null, 100);
    expect(url.startsWith('https://wa.me/?text=')).toBe(true);
  });

  it('buildTrackingWaUrl builds encoded wa.me link with tracking URL', () => {
    const phone = '9876543210';
    const url = buildTrackingWaUrl(phone, 'Jane Doe', 'https://rapido.bike/track/xyz123');
    expect(url).toContain(`https://wa.me/91${phone}?text=`);

    const rawText = decodeURIComponent(url.split('text=')[1]);
    expect(rawText).toBe(
      `Hi Jane Doe! 🛵 Your ${restaurant.name} order is on the way.\nTrack here: https://rapido.bike/track/xyz123`
    );
  });
});

describe('RapidoDispatch Component [C2.3, C2.4, C2.5, C2.6]', () => {
  const originalEnv = process.env.NEXT_PUBLIC_OWNER_WA_NUMBER;

  beforeEach(() => {
    process.env.NEXT_PUBLIC_OWNER_WA_NUMBER = '919876500000';
  });

  afterEach(() => {
    process.env.NEXT_PUBLIC_OWNER_WA_NUMBER = originalEnv;
  });

  it('renders collapsed icon first, then WhatsApp panel after toggle', () => {
    render(
      <RapidoDispatch
        orderId="ord-1"
        friendlyId="#GR-1001"
        customerName="Jane Doe"
        customerPhone="9876543210"
        deliveryAddress="123 MG Road"
        lat={12.9716}
        lng={77.5946}
        totalAmount={450}
      />
    );

    expect(screen.getByRole('button', { name: /Open Rapido WhatsApp tools/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Open Rapido WhatsApp tools/i }));

    expect(screen.getByText(/Rapido WhatsApp tools/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Msg Customer/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Get Address/i })).toBeInTheDocument();
  });

  it('all <a> links have target="_blank" and rel="noopener noreferrer" [C2.5]', () => {
    render(
      <RapidoDispatch
        orderId="ord-1"
        friendlyId="#GR-1001"
        customerName="Jane Doe"
        customerPhone="9876543210"
        deliveryAddress="123 MG Road"
        lat={12.9716}
        lng={77.5946}
        totalAmount={450}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Open Rapido WhatsApp tools/i }));

    const links = screen.getAllByRole('link');
    expect(links.length).toBeGreaterThanOrEqual(2);

    links.forEach((link) => {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    });
  });

  it('handles tracking link expand, input change, and clear', () => {
    render(
      <RapidoDispatch
        orderId="ord-1"
        friendlyId="#GR-1001"
        customerName="Jane Doe"
        customerPhone="9876543210"
        deliveryAddress="123 MG Road"
        lat={12.9716}
        lng={77.5946}
        totalAmount={450}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Open Rapido WhatsApp tools/i }));

    // Initial state: tracking input is not visible
    const openTrackingBtn = screen.getByRole('button', {
      name: /\+ Paste Rapido tracking link to send customer/i,
    });
    expect(openTrackingBtn).toBeInTheDocument();

    // Click to open tracking section
    fireEvent.click(openTrackingBtn);

    const input = screen.getByPlaceholderText(/Paste Rapido tracking link\.\.\./i) as HTMLInputElement;
    expect(input).toBeInTheDocument();

    // Type tracking link
    fireEvent.change(input, { target: { value: 'https://rapido.bike/track/order-456' } });

    const sendBtn = screen.getByRole('link', { name: /Send Tracking to Customer/i });
    expect(sendBtn).toBeInTheDocument();
    expect(sendBtn).toHaveAttribute('target', '_blank');
    expect(sendBtn).toHaveAttribute('rel', 'noopener noreferrer');

    const decodedHref = decodeURIComponent(sendBtn.getAttribute('href') || '');
    expect(decodedHref).toContain('Track here: https://rapido.bike/track/order-456');

    // Close and clear
    const closeBtn = screen.getByRole('button', { name: /Close tracking input/i });
    fireEvent.click(closeBtn);

    // Reverts back to initial "+ Paste Rapido tracking link" button
    expect(
      screen.getByRole('button', { name: /\+ Paste Rapido tracking link to send customer/i })
    ).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Paste Rapido tracking link\.\.\./i)).not.toBeInTheDocument();
  });

  it('handles unset NEXT_PUBLIC_OWNER_WA_NUMBER without crashing [C2.6]', () => {
    delete process.env.NEXT_PUBLIC_OWNER_WA_NUMBER;

    render(
      <RapidoDispatch
        orderId="ord-1"
        friendlyId="#GR-1001"
        customerName="Jane Doe"
        customerPhone="9876543210"
        deliveryAddress="123 MG Road"
        lat={null}
        lng={null}
        totalAmount={450}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Open Rapido WhatsApp tools/i }));

    const getAddressLink = screen.getByRole('link', { name: /Get Address/i });
    expect(getAddressLink).toBeInTheDocument();
    expect(getAddressLink.getAttribute('href')).toMatch(/^https:\/\/wa\.me\/\?text=/);
  });
});

describe('OrderCard RapidoDispatch Render Gate [C2.2 rev.]', () => {
  const dummyHandlers = {
    updating: false,
    onAccept: vi.fn(),
    onFoodReady: vi.fn(),
    onDispatch: vi.fn(),
    onMarkDelivered: vi.fn(),
  };

  it('renders Rapido icon when order_status is ready and rider_id is null', () => {
    const order = toOrderRecord(
      createMockOrderRow({
        order_status: 'ready',
        rider_id: null,
      })
    );

    render(<OrderCard order={order} {...dummyHandlers} />);

    expect(screen.getByRole('button', { name: /Open Rapido WhatsApp tools/i })).toBeInTheDocument();
  });

  it('renders Rapido icon when order is ready and rider is assigned', () => {
    const order = toOrderRecord(
      createMockOrderRow({
        order_status: 'ready',
        rider_id: 'rider-uuid-1234',
      })
    );

    render(<OrderCard order={order} {...dummyHandlers} />);

    expect(screen.getByRole('button', { name: /Open Rapido WhatsApp tools/i })).toBeInTheDocument();
  });

  it('renders Rapido icon when order is preparing and rider_id is null', () => {
    const order = toOrderRecord(
      createMockOrderRow({
        order_status: 'preparing',
        rider_id: null,
      })
    );

    render(<OrderCard order={order} {...dummyHandlers} />);

    expect(screen.getByRole('button', { name: /Open Rapido WhatsApp tools/i })).toBeInTheDocument();
  });

  it('renders Rapido icon when order is confirmed and rider_id is null', () => {
    const order = toOrderRecord(
      createMockOrderRow({
        order_status: 'confirmed',
        rider_id: null,
      })
    );

    render(<OrderCard order={order} {...dummyHandlers} />);

    expect(screen.getByRole('button', { name: /Open Rapido WhatsApp tools/i })).toBeInTheDocument();
  });

  it('renders Rapido icon when order is out_for_delivery', () => {
    const order = toOrderRecord(
      createMockOrderRow({
        order_status: 'out_for_delivery',
        rider_id: null,
      })
    );

    render(<OrderCard order={order} {...dummyHandlers} />);

    expect(screen.getByRole('button', { name: /Open Rapido WhatsApp tools/i })).toBeInTheDocument();
  });

  it('renders Rapido icon when order is delivered', () => {
    const order = toOrderRecord(
      createMockOrderRow({
        order_status: 'delivered',
        rider_id: null,
      })
    );

    render(<OrderCard order={order} {...dummyHandlers} />);

    expect(screen.getByRole('button', { name: /Open Rapido WhatsApp tools/i })).toBeInTheDocument();
  });

  it('renders Rapido icon when order is cancelled', () => {
    const order = toOrderRecord(
      createMockOrderRow({
        order_status: 'cancelled',
        rider_id: null,
      })
    );

    render(<OrderCard order={order} {...dummyHandlers} />);

    expect(screen.getByRole('button', { name: /Open Rapido WhatsApp tools/i })).toBeInTheDocument();
  });

  it('WhatsApp panel opens from the icon on a non-ready card too (display-only)', () => {
    const order = toOrderRecord(
      createMockOrderRow({
        order_status: 'preparing',
        rider_id: null,
      })
    );

    render(<OrderCard order={order} {...dummyHandlers} />);

    fireEvent.click(screen.getByRole('button', { name: /Open Rapido WhatsApp tools/i }));
    expect(screen.getByRole('link', { name: /Msg Customer/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Get Address/i })).toBeInTheDocument();
  });
});
