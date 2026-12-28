import React from 'react';
import { restaurant } from '../../../../config/restaurant';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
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

vi.mock('qrcode', () => ({
  default: {
    toDataURL: vi.fn().mockResolvedValue('data:image/png;base64,QRDATA'),
  },
}));

vi.mock('@/app/actions/rapidoDropActions', () => ({
  createRapidoDropUrl: vi.fn(),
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
import { createRapidoDropUrl } from '@/app/actions/rapidoDropActions';
import QRCode from 'qrcode';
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

function mintOk(url = 'https://app.example.com/drop/token-abc', ttlMs = 30 * 60_000) {
  return {
    success: true,
    data: {
      url,
      expiresAt: new Date(Date.now() + ttlMs).toISOString(),
    },
  };
}

function baseProps(overrides: Partial<React.ComponentProps<typeof RapidoDispatch>> = {}) {
  return {
    orderId: 'ord-1',
    friendlyId: '#GR-1001',
    customerName: 'Jane Doe',
    customerPhone: '9876543210',
    deliveryAddress: '123 MG Road',
    lat: 12.9716,
    lng: 77.5946,
    totalAmount: 450,
    orderStatus: 'ready',
    riderId: null,
    isRapidoBooked: false,
    updating: false,
    onBookRapido: vi.fn().mockResolvedValue({ success: true }),
    onUnbookRapido: vi.fn().mockResolvedValue({ success: true }),
    onDispatch: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe('RapidoDispatch Component [C2.3, C2.4, C2.5, C2.6, #147]', () => {
  const originalEnv = process.env.NEXT_PUBLIC_OWNER_WA_NUMBER;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NEXT_PUBLIC_OWNER_WA_NUMBER = '919876500000';
    vi.mocked(createRapidoDropUrl).mockResolvedValue(mintOk());
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env.NEXT_PUBLIC_OWNER_WA_NUMBER = originalEnv;
  });

  it('opens a single Rapido panel, mints QR with expiry countdown, and preserves WhatsApp tools', async () => {
    const props = baseProps({ orderStatus: 'preparing' });
    render(<RapidoDispatch {...props} />);

    expect(screen.getByTestId('rapido-control')).toBeInTheDocument();
    expect(screen.queryByTestId('rapido-panel')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Rapido/i }));

    expect(await screen.findByTestId('rapido-panel')).toBeInTheDocument();
    expect(createRapidoDropUrl).toHaveBeenCalledWith('ord-1');
    expect(props.onBookRapido).not.toHaveBeenCalled();

    const qr = await screen.findByTestId('rapido-drop-qr');
    expect(qr).toHaveAttribute('src', 'data:image/png;base64,QRDATA');
    expect(QRCode.toDataURL).toHaveBeenCalledWith(
      'https://app.example.com/drop/token-abc',
      expect.objectContaining({ width: 220 })
    );
    expect(screen.getByTestId('rapido-qr-expiry')).toHaveTextContent(/\d{2}:\d{2}/);

    // WhatsApp tools remain inside the expanded panel
    expect(screen.getByRole('link', { name: /Msg Customer/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Get Address/i })).toBeInTheDocument();
  });

  it('all <a> links have target="_blank" and rel="noopener noreferrer" [C2.5]', async () => {
    render(<RapidoDispatch {...baseProps()} />);
    fireEvent.click(screen.getByRole('button', { name: /Rapido/i }));
    await screen.findByTestId('rapido-drop-qr');

    const links = screen.getAllByRole('link');
    expect(links.length).toBeGreaterThanOrEqual(2);

    links.forEach((link) => {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    });
  });

  it('handles tracking link expand, input change, and clear inside the unified panel', async () => {
    render(<RapidoDispatch {...baseProps()} />);
    fireEvent.click(screen.getByRole('button', { name: /Rapido/i }));
    await screen.findByTestId('rapido-drop-qr');

    const openTrackingBtn = screen.getByRole('button', {
      name: /\+ Paste Rapido tracking link to send customer/i,
    });
    expect(openTrackingBtn).toBeInTheDocument();

    fireEvent.click(openTrackingBtn);

    const input = screen.getByPlaceholderText(/Paste Rapido tracking link\.\.\./i) as HTMLInputElement;
    expect(input).toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'https://rapido.bike/track/order-456' } });

    const sendBtn = screen.getByRole('link', { name: /Send Tracking to Customer/i });
    expect(sendBtn).toBeInTheDocument();
    expect(sendBtn).toHaveAttribute('target', '_blank');
    expect(sendBtn).toHaveAttribute('rel', 'noopener noreferrer');

    const decodedHref = decodeURIComponent(sendBtn.getAttribute('href') || '');
    expect(decodedHref).toContain('Track here: https://rapido.bike/track/order-456');

    const closeBtn = screen.getByRole('button', { name: /Close tracking input/i });
    fireEvent.click(closeBtn);

    expect(
      screen.getByRole('button', { name: /\+ Paste Rapido tracking link to send customer/i })
    ).toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Paste Rapido tracking link\.\.\./i)).not.toBeInTheDocument();
  });

  it('handles unset NEXT_PUBLIC_OWNER_WA_NUMBER without crashing [C2.6]', async () => {
    delete process.env.NEXT_PUBLIC_OWNER_WA_NUMBER;

    render(<RapidoDispatch {...baseProps({ lat: null, lng: null })} />);
    fireEvent.click(screen.getByRole('button', { name: /Rapido/i }));
    await screen.findByTestId('rapido-drop-qr');

    const getAddressLink = screen.getByRole('link', { name: /Get Address/i });
    expect(getAddressLink).toBeInTheDocument();
    expect(getAddressLink.getAttribute('href')).toMatch(/^https:\/\/wa\.me\/\?text=/);
  });

  it('shows live expiry countdown, transitions to expired state, and regenerates on New QR', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-27T10:00:00.000Z'));

    vi.mocked(createRapidoDropUrl)
      .mockResolvedValueOnce({
        success: true,
        data: {
          url: 'https://app.example.com/drop/first',
          expiresAt: '2026-12-27T10:00:05.000Z',
        },
      })
      .mockResolvedValueOnce({
        success: true,
        data: {
          url: 'https://app.example.com/drop/second',
          expiresAt: '2026-12-27T10:30:05.000Z',
        },
      });

    render(<RapidoDispatch {...baseProps()} />);
    fireEvent.click(screen.getByRole('button', { name: /^Rapido$/i }));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByTestId('rapido-drop-qr')).toBeInTheDocument();
    expect(screen.getByTestId('rapido-qr-expiry')).toHaveTextContent('Expires in 00:05');

    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    expect(screen.getByTestId('rapido-qr-expiry')).toHaveTextContent('Expires in 00:02');

    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByTestId('rapido-qr-expired')).toHaveTextContent('This drop link has expired.');

    fireEvent.click(screen.getByRole('button', { name: /^New QR$/i }));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(createRapidoDropUrl).toHaveBeenCalledTimes(2);
    expect(QRCode.toDataURL).toHaveBeenLastCalledWith(
      'https://app.example.com/drop/second',
      expect.any(Object)
    );
    expect(screen.getByTestId('rapido-drop-qr')).toBeInTheDocument();
    expect(screen.getByTestId('rapido-qr-expiry')).toHaveTextContent('Expires in 30:00');
  });

  it('supports Book -> Booked -> gated Dispatched -> Unbook inside the panel without double-clicks', async () => {
    let resolveBook: ((v: { success: boolean }) => void) | undefined;
    const onBookRapido = vi.fn(
      () =>
        new Promise<{ success: boolean }>((resolve) => {
          resolveBook = resolve;
        })
    );
    const props = baseProps({ orderStatus: 'preparing', onBookRapido });
    const { rerender } = render(<RapidoDispatch {...props} />);

    fireEvent.click(screen.getByRole('button', { name: /^Rapido$/i }));
    const bookBtn = await screen.findByRole('button', { name: /^Book$/i });
    fireEvent.click(bookBtn);
    fireEvent.click(bookBtn);

    expect(onBookRapido).toHaveBeenCalledTimes(1);
    expect(onBookRapido).toHaveBeenCalledWith('ord-1');

    resolveBook?.({ success: true });
    await waitFor(() => expect(bookBtn).not.toBeDisabled());

    rerender(<RapidoDispatch {...props} isRapidoBooked />);
    expect(screen.getByTestId('rapido-booked-badge')).toHaveTextContent('Booked');
    expect(screen.getByRole('button', { name: /^Booked$/i })).toBeInTheDocument();

    const dispatchedPreparing = screen.getByRole('button', { name: /^Dispatched$/i });
    expect(dispatchedPreparing).toBeDisabled();
    expect(screen.getByText('Mark Food Ready first')).toBeInTheDocument();

    rerender(<RapidoDispatch {...props} orderStatus="ready" isRapidoBooked />);
    const dispatchedReady = screen.getByRole('button', { name: /^Dispatched$/i });
    expect(dispatchedReady).toBeEnabled();
    expect(screen.queryByText('Mark Food Ready first')).not.toBeInTheDocument();

    fireEvent.click(dispatchedReady);
    await waitFor(() => expect(props.onDispatch).toHaveBeenCalledWith('ord-1'));

    fireEvent.click(screen.getByRole('button', { name: /^Unbook$/i }));
    await waitFor(() => expect(props.onUnbookRapido).toHaveBeenCalledWith('ord-1'));
    await waitFor(() => expect(screen.queryByTestId('rapido-panel')).not.toBeInTheDocument());
  });

  it('surfaces inline control errors for Book, Unbook, and Dispatch failures without window.confirm', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    const props = baseProps({
      onBookRapido: vi.fn().mockResolvedValue({ success: false, error: 'Book failed' }),
      onUnbookRapido: vi.fn().mockResolvedValue({ success: false, error: 'Unbook failed' }),
      onDispatch: vi.fn().mockRejectedValue(new Error('Dispatch failed')),
    });
    const { rerender } = render(<RapidoDispatch {...props} />);

    fireEvent.click(screen.getByRole('button', { name: /^Rapido$/i }));
    fireEvent.click(await screen.findByRole('button', { name: /^Book$/i }));
    expect(await screen.findByTestId('rapido-control-error')).toHaveTextContent('Book failed');
    expect(confirmSpy).not.toHaveBeenCalled();

    rerender(<RapidoDispatch {...props} isRapidoBooked />);
    fireEvent.click(await screen.findByRole('button', { name: /^Unbook$/i }));
    expect(await screen.findByTestId('rapido-control-error')).toHaveTextContent('Unbook failed');
    expect(screen.getByTestId('rapido-panel')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Dispatched$/i }));
    expect(await screen.findByTestId('rapido-control-error')).toHaveTextContent('Failed to dispatch order');
    confirmSpy.mockRestore();
  });

  it('surfaces mint error with Retry and recovers when mint succeeds', async () => {
    vi.mocked(createRapidoDropUrl)
      .mockResolvedValueOnce({ success: false, error: 'Drop link error' })
      .mockResolvedValueOnce(mintOk());

    render(<RapidoDispatch {...baseProps()} />);
    fireEvent.click(screen.getByRole('button', { name: /^Rapido$/i }));

    expect(await screen.findByTestId('rapido-mint-error')).toHaveTextContent('Drop link error');
    fireEvent.click(screen.getByRole('button', { name: /^Retry$/i }));
    expect(await screen.findByTestId('rapido-drop-qr')).toBeInTheDocument();
  });

  it('surfaces error when QRCode.toDataURL fails and recovers on Retry', async () => {
    vi.mocked(QRCode.toDataURL)
      .mockRejectedValueOnce(new Error('QR encode error'))
      .mockResolvedValueOnce('data:image/png;base64,QR_RECOVERED' as never);

    render(<RapidoDispatch {...baseProps()} />);
    fireEvent.click(screen.getByRole('button', { name: /^Rapido$/i }));

    expect(await screen.findByTestId('rapido-mint-error')).toHaveTextContent(
      'Could not create the Rapido drop link.'
    );
    fireEvent.click(screen.getByRole('button', { name: /^Retry$/i }));
    expect(await screen.findByTestId('rapido-drop-qr')).toHaveAttribute(
      'src',
      'data:image/png;base64,QR_RECOVERED'
    );
  });

  it('shows clear ineligible reason for confirmed or rider-assigned orders while keeping WhatsApp tools', () => {
    render(
      <RapidoDispatch
        {...baseProps({ orderStatus: 'ready', riderId: 'rider-1', isRapidoBooked: true })}
      />
    );

    expect(screen.getByTestId('rapido-tools')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Open Rapido panel/i }));

    expect(screen.getByTestId('rapido-ineligible-reason')).toHaveTextContent(
      /only available for preparing or ready orders with no rider assigned/i
    );
    expect(createRapidoDropUrl).not.toHaveBeenCalled();
    expect(screen.queryByTestId('rapido-drop-qr')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Book$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Dispatched$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Unbook$/i })).not.toBeInTheDocument();

    // WhatsApp tools remain accessible
    expect(screen.getByRole('link', { name: /Msg Customer/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Get Address/i })).toBeInTheDocument();
  });
});

describe('OrderCard RapidoDispatch Render Gate [#147]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(createRapidoDropUrl).mockResolvedValue(mintOk());
  });

  const dummyHandlers = {
    updating: false,
    onAccept: vi.fn(),
    onFoodReady: vi.fn(),
    onDispatch: vi.fn(),
    onMarkDelivered: vi.fn(),
    onBookRapido: vi.fn().mockResolvedValue({ success: true }),
    onUnbookRapido: vi.fn().mockResolvedValue({ success: true }),
  };

  it.each([
    ['confirmed', null, 'rapido-tools'],
    ['preparing', 'rider-1', 'rapido-tools'],
    ['preparing', null, 'rapido-control'],
    ['ready', null, 'rapido-control'],
    ['out_for_delivery', null, 'rapido-tools'],
    ['delivered', null, 'rapido-tools'],
    ['cancelled', null, 'rapido-tools'],
  ] as const)('status %s with rider %s renders %s', (status, riderId, testId) => {
    const order = toOrderRecord(
      createMockOrderRow({
        order_status: status,
        rider_id: riderId,
      })
    );

    render(<OrderCard order={order} {...dummyHandlers} />);

    expect(screen.getByTestId(testId)).toBeInTheDocument();
  });

  it('replaces separate Book Rapido / Booked-for-Rapido controls with unified panel on OrderCard', async () => {
    const onBookRapido = vi.fn().mockResolvedValue({ success: true });
    const onUnbookRapido = vi.fn().mockResolvedValue({ success: true });
    const order = toOrderRecord(
      createMockOrderRow({
        order_status: 'ready',
        rider_id: null,
        rapido_booked_at: null,
      })
    );

    const { rerender } = render(
      <OrderCard
        order={order}
        {...dummyHandlers}
        onBookRapido={onBookRapido}
        onUnbookRapido={onUnbookRapido}
      />
    );

    expect(screen.queryByRole('button', { name: /Book Rapido/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Rapido$/i }));

    expect(await screen.findByTestId('rapido-drop-qr')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Msg Customer/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Get Address/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Book$/i }));
    await waitFor(() => expect(onBookRapido).toHaveBeenCalledWith(order.id));

    rerender(
      <OrderCard
        order={toOrderRecord(
          createMockOrderRow({
            order_status: 'ready',
            rider_id: null,
            rapido_booked_at: '2026-12-27T10:00:00Z',
          })
        )}
        {...dummyHandlers}
        onBookRapido={onBookRapido}
        onUnbookRapido={onUnbookRapido}
      />
    );

    expect(screen.getByTestId('rapido-booked-badge')).toHaveTextContent('Booked');
    expect(screen.getByRole('button', { name: /^Dispatched$/i })).toBeEnabled();
    expect(screen.getByRole('button', { name: /^Unbook$/i })).toBeInTheDocument();
  });
});
