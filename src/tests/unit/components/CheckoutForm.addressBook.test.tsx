import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import CheckoutForm from '@/components/CheckoutForm';
import { ADDRESS_BOOK_CAP, findAddressByCoords } from '@/lib/addressBook';
import { readCustomerCache } from '@/lib/customerCache';
import { quoteDeliveryFee } from '@/app/actions/distanceActions';
import { createOrder, quoteOrder } from '@/app/actions/orderActions';

const ADDRESS_BOOK_KEY = 'resto_addresses_v1:tenant-a';
const mockPush = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('next/script', () => ({ default: () => null }));
vi.mock('framer-motion', () => ({
  motion: new Proxy(
    {},
    {
      get: (_t: unknown, prop: string) =>
        prop === 'button'
          ? ({ children, ...p }: { children: React.ReactNode }) => React.createElement('button', p, children)
          : ({ children, ...p }: { children: React.ReactNode }) => React.createElement('div', p, children),
    },
  ),
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
}));

const mockClearCart = vi.fn();
vi.mock('@/hooks/useCart', () => ({
  useCart: () => ({
    items: [{ id: 'item-1', name: 'Butter Chicken', price: 450, quantity: 1 }],
    totalPrice: 450,
    clearCart: mockClearCart,
    mounted: true,
  }),
}));

vi.mock('@/app/actions/orderActions', () => ({
  createOrder: vi.fn(),
  generateRazorpayOrder: vi.fn(),
  verifyPaymentSignature: vi.fn(),
  quoteOrder: vi.fn().mockResolvedValue({ success: true, data: { total_amount: 480, delivery_fee: 30, distance_km: 0, discount_amount: 0 } }),
  cancelOrder: vi.fn(),
}));
vi.mock('@/app/actions/checkoutBootstrapActions', () => ({
  getCheckoutBootstrap: vi.fn().mockResolvedValue({
    success: true,
    data: {
      payment: { onlinePayEnabled: true, keyId: 'rzp_test_dummy' },
      codEnabled: true,
      tax: { taxEnabled: false, gstRate: 5 },
      offers: [],
    },
  }),
  getPhoneOrderEligibility: vi.fn().mockResolvedValue({
    success: true,
    data: { codEnabled: true, prepaidOnly: false, codAllowed: true },
  }),
}));

vi.mock('@/app/actions/offerActions', () => ({
  getActiveOffers: vi.fn().mockResolvedValue({ success: true, data: [] }),
}));
vi.mock('@/app/actions/settingsActions', () => ({
  getAppSettings: vi.fn().mockResolvedValue({ success: true, data: { delivery_enabled: true, max_delivery_radius: 10 } }),
}));
vi.mock('@/app/actions/distanceActions', () => ({
  quoteDeliveryFee: vi.fn(),
}));
vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/lib/validation', () => ({
  getRestoCoordinates: () => ({ lat: 28.6, lng: 77.2 }),
}));
vi.mock('@/lib/pricing', () => ({
  calculateDeliveryFee: (km: number) => Math.max(20, Math.ceil(km - 1e-9) * 12),
}));
vi.mock('@/lib/batch', () => ({
  estimateRoadRoute: () => ({ distanceKm: 4.35, durationSeconds: 700 }),
}));

const savedAddresses = [
  { id: 'a1', label: 'Home', address: 'Flat 402, Sector 15, Rohini', lat: 28.7041, lng: 77.1025, distanceKm: 4.6, savedAt: 1 },
  { id: 'a2', label: 'Office', address: 'Tower B, Cyber Hub', lat: 28.495, lng: 77.089, distanceKm: 6.2, savedAt: 2 },
];
const seedBook = () => localStorage.setItem(ADDRESS_BOOK_KEY, JSON.stringify(savedAddresses));
const seedCustomer = (lat: number, lng: number) => localStorage.setItem(
  'resto_customer_v1:tenant-a',
  JSON.stringify({ name: 'John Doe', phone: '9876543210', address: 'Flat 402, Sector 15, Rohini', lat, lng, savedAt: Date.now() })
);

describe('address book wiring (VC-1/VC-2/VC-3)', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    (quoteDeliveryFee as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { distanceKm: 5.4, deliveryFee: Math.ceil(5.4) * 12 } });
  });
  afterEach(() => { localStorage.clear(); });

  it.each([4, 501])('rejects a trimmed address of %i characters on save, COD, and online checkout', async (length) => {
    seedCustomer(28.5355, 77.391);
    await act(async () => { render(<CheckoutForm tenantId="tenant-a" />); });

    const address = screen.getByLabelText(/Complete Delivery Address/i);
    fireEvent.change(address, { target: { value: `  ${'a'.repeat(length)}  ` } });
    fireEvent.change(screen.getByLabelText(/Save this pin as/i), { target: { value: 'Work' } });
    await act(async () => { fireEvent.click(screen.getByTestId('save-address-row')); });
    const message = /Please enter your complete delivery address \(5–500 characters\)\./;
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(quoteDeliveryFee).not.toHaveBeenCalled();

    const codButton = screen.getByRole('button', { name: /Cash on Delivery/i });
    await act(async () => { fireEvent.click(codButton); });
    expect(screen.getAllByText(message)).toHaveLength(2);
    expect(quoteOrder).not.toHaveBeenCalled();

    await act(async () => { fireEvent.submit(address.closest('form')!); });
    expect(screen.getAllByText(message)).toHaveLength(2);
    expect(quoteOrder).not.toHaveBeenCalled();
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('shows the address validation message when a customer submits an empty address', async () => {
    seedCustomer(28.5355, 77.391);
    await act(async () => { render(<CheckoutForm tenantId="tenant-a" />); });

    const address = screen.getByLabelText(/Complete Delivery Address/i);
    fireEvent.change(address, { target: { value: '' } });
    await act(async () => { fireEvent.submit(address.closest('form')!); });

    expect(screen.getByText('Please enter your complete delivery address (5–500 characters).')).toBeInTheDocument();
    expect(quoteOrder).not.toHaveBeenCalled();
  });

  it.each([5, 500])('quotes an address at the trimmed length boundary of %i characters', async (length) => {
    seedCustomer(28.5355, 77.391);
    await act(async () => { render(<CheckoutForm tenantId="tenant-a" />); });

    const address = 'a'.repeat(length);
    // Ask for price confirmation so this exercise stops at the quote.
    vi.mocked(quoteOrder).mockResolvedValueOnce({ success: true, data: {
      total_amount: 1000, delivery_fee: 30, distance_km: 1, discount_amount: 0,
    } });
    fireEvent.change(screen.getByLabelText(/Complete Delivery Address/i), { target: { value: `  ${address}  ` } });
    const codButton = screen.getByRole('button', { name: /Cash on Delivery/i });
    await act(async () => { fireEvent.click(codButton); });

    expect(quoteOrder).toHaveBeenCalledWith(expect.objectContaining({ delivery_address: address }));
  });

  it('selecting a saved address sets the exact slab fee without any server call (VC-1)', async () => {
    seedBook(); // no customer cache: book loads on mount regardless
    let view: ReturnType<typeof render>;
    await act(async () => { view = render(<CheckoutForm tenantId="tenant-a" />); });
    expect(quoteDeliveryFee).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('address-radio-a2')); // 6.2 km -> ceil(6.2)*12 = 84
    const addressInput = screen.getByLabelText(/Complete Delivery Address/i) as HTMLTextAreaElement;
    expect(addressInput.value).toBe('Tower B, Cyber Hub');
    expect(screen.getAllByText(/₹84(\.00)?/).length).toBeGreaterThan(0);
    expect(screen.getByText(/fee is exact/i)).toBeInTheDocument();
    expect(quoteDeliveryFee).not.toHaveBeenCalled(); // zero API cost on select
    expect(readCustomerCache('tenant-a')).toMatchObject({ address: 'Tower B, Cyber Hub', lat: 28.495, lng: 77.089 });
    view!.unmount();
  });

  it('hydration prefers the matching saved entry over the estimate (VC-2)', async () => {
    seedBook();
    seedCustomer(28.7041, 77.1025);
    let view: ReturnType<typeof render>;
    await act(async () => { view = render(<CheckoutForm tenantId="tenant-a" />); });
    expect(screen.getByTestId('address-radio-a1')).toBeChecked();
    const addressInput = screen.getByLabelText(/Complete Delivery Address/i) as HTMLTextAreaElement;
    expect(addressInput.value).toBe('Flat 402, Sector 15, Rohini');
    view!.unmount();
  });

  it('save-current-pin issues exactly one quote and persists distanceKm (VC-3)', async () => {
    seedCustomer(28.5355, 77.391); // hydrated confirmed pin, no matching radio
    let view: ReturnType<typeof render>;
    await act(async () => { view = render(<CheckoutForm tenantId="tenant-a" />); });
    fireEvent.change(screen.getByLabelText(/Save this pin as/i), { target: { value: 'Work' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('save-address-row'));
    });
    expect(quoteDeliveryFee).toHaveBeenCalledTimes(1);
    const entry = findAddressByCoords('tenant-a', 28.5355, 77.391)!;
    expect(entry).not.toBeNull();
    expect(entry.distanceKm).toBe(5.4);
    expect(entry.label).toBe('Work');
    view!.unmount();
    await act(async () => { render(<CheckoutForm tenantId="tenant-a" />); });
    expect(screen.getByTestId('address-radio-' + findAddressByCoords('tenant-a', 28.5355, 77.391)!.id)).toBeTruthy();
  });

  it('crossing or removing one address card removes only that card and keeps the other (no 2-for-1 delete bug)', async () => {
    seedBook(); // loads a1 (Home) and a2 (Office)
    let view: ReturnType<typeof render>;
    await act(async () => { view = render(<CheckoutForm tenantId="tenant-a" />); });
    expect(screen.getByTestId('address-radio-a1')).toBeInTheDocument();
    expect(screen.getByTestId('address-radio-a2')).toBeInTheDocument();

    // Remove only a1
    await act(async () => {
      fireEvent.click(screen.getByTestId('address-remove-a1'));
    });

    // a1 is removed, a2 remains!
    expect(screen.queryByTestId('address-radio-a1')).toBeNull();
    expect(screen.getByTestId('address-radio-a2')).toBeInTheDocument();
    view!.unmount();
  });

  it('saving twice at the same pin renders exactly one card (state syncs with the book)', async () => {
    seedCustomer(28.5355, 77.391); // confirmed pin + non-empty address
    let view: ReturnType<typeof render>;
    await act(async () => { view = render(<CheckoutForm tenantId="tenant-a" />); });

    fireEvent.change(screen.getByLabelText(/Save this pin as/i), { target: { value: 'Home' } });
    await act(async () => { fireEvent.click(screen.getByTestId('save-address-row')); });

    fireEvent.change(screen.getByLabelText(/Save this pin as/i), { target: { value: 'Gym' } });
    await act(async () => { fireEvent.click(screen.getByTestId('save-address-row')); });

    expect(screen.queryAllByTestId(/address-radio-/)).toHaveLength(1);
    expect(screen.getByText('Gym')).toBeInTheDocument();
    view!.unmount();
  });

  it('save callout is not offered when address textarea is blank (V2)', async () => {
    localStorage.setItem(
      'resto_customer_v1:tenant-a',
      JSON.stringify({ name: 'John Doe', phone: '9876543210', address: '', lat: 28.5355, lng: 77.391, savedAt: Date.now() })
    );
    let view: ReturnType<typeof render>;
    await act(async () => { view = render(<CheckoutForm tenantId="tenant-a" />); });

    // With blank address, the save-address-row callout is hidden
    expect(screen.queryByTestId('save-address-row')).toBeNull();

    // Type an address into textarea
    fireEvent.change(screen.getByLabelText(/Complete Delivery Address/i), { target: { value: '123 Test Street' } });

    // Now save callout becomes available
    expect(screen.getByTestId('save-address-row')).toBeInTheDocument();
    view!.unmount();
  });

  it('saved address card explicitly displays base fee (V3)', async () => {
    seedBook();
    let view: ReturnType<typeof render>;
    await act(async () => { view = render(<CheckoutForm tenantId="tenant-a" />); });

    // Address a2 is 6.2 km -> ceil(6.2)*12 = ₹84 -> card explicitly shows the base fee
    expect(screen.getByText('₹84 base fee')).toBeInTheDocument();
    view!.unmount();
  });

  it('out-of-range saved address fails server quote on COD and does not create order (V5)', async () => {
    seedBook();
    (quoteOrder as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      success: false,
      error: 'Delivery address is outside our service area.',
    });

    let view: ReturnType<typeof render>;
    await act(async () => { view = render(<CheckoutForm tenantId="tenant-a" />); });

    // Select saved address a2
    fireEvent.click(screen.getByTestId('address-radio-a2'));

    // Attempt COD
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Cash on Delivery/i }));
    });

    expect(quoteOrder).toHaveBeenCalled();
    expect(createOrder).not.toHaveBeenCalled();
    expect(screen.getByText('Delivery address is outside our service area.')).toBeInTheDocument();
    view!.unmount();
  });

  it('cap constant is 5 (lib contract referenced by the save flow)', () => {
    expect(ADDRESS_BOOK_CAP).toBe(5);
  });
});
