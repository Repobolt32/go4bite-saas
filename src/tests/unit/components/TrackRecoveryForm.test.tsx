import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { CUSTOMER_CACHE_KEY } from '@/lib/customerCache';

const mockRecover = vi.fn();
const mockRefresh = vi.fn();

vi.mock('@/app/actions/trackActions', () => ({
  recoverOrdersByPhone: (...args: unknown[]) => mockRecover(...args),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mockRefresh }),
}));

import TrackRecoveryForm from '@/components/track/TrackRecoveryForm';

function seedCache(phone: string, overrides: Record<string, unknown> = {}) {
  const base = {
    name: 'Alice',
    phone,
    address: '123 Main St',
    lat: 12.9716,
    lng: 77.5946,
    savedAt: Date.now(),
  };
  localStorage.setItem(CUSTOMER_CACHE_KEY, JSON.stringify({ ...base, ...overrides }));
}

const fakeOrder = {
  id: '11111111-1111-1111-1111-111111111111',
  friendly_id: 'GO-0001',
  order_status: 'preparing',
  created_at: new Date().toISOString(),
  total_amount: 450,
  items: [{ name: 'Paneer', quantity: 1 }],
};

describe('TrackRecoveryForm', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
    mockRecover.mockReset();
    mockRefresh.mockReset();
  });

  it('prefills from resto_customer_v1 when present', async () => {
    seedCache('9876543210');
    render(<TrackRecoveryForm />);
    const input = screen.getByLabelText(/phone number/i) as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe('9876543210'));
  });

  it('input empty when no cache', async () => {
    render(<TrackRecoveryForm />);
    const input = screen.getByLabelText(/phone number/i) as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe(''));
    expect(input.value).toBe('');
  });

  it('does not submit on mount', async () => {
    seedCache('9876543210');
    render(<TrackRecoveryForm />);
    await waitFor(() =>
      expect((screen.getByLabelText(/phone number/i) as HTMLInputElement).value).toBe('9876543210')
    );
    expect(mockRecover).not.toHaveBeenCalled();
  });

  it('success non-empty → cache phone updated and name/address/lat/lng preserved and refresh called', async () => {
    seedCache('1111111111');
    mockRecover.mockResolvedValue({ success: true, data: [fakeOrder] });
    render(<TrackRecoveryForm />);
    const input = screen.getByLabelText(/phone number/i) as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe('1111111111'));
    fireEvent.change(input, { target: { value: '9876543210' } });
    fireEvent.click(screen.getByRole('button', { name: /find my orders/i }));
    await waitFor(() => expect(mockRecover).toHaveBeenCalledWith('9876543210'));
    await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1));
    const raw = localStorage.getItem(CUSTOMER_CACHE_KEY);
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw as string) as Record<string, unknown>;
    expect(parsed.phone).toBe('9876543210');
    expect(parsed.name).toBe('Alice');
    expect(parsed.address).toBe('123 Main St');
    expect(parsed.lat).toBe(12.9716);
    expect(parsed.lng).toBe(77.5946);
    expect(parsed.savedAt).toBeDefined();
  });

  it('success non-empty with no prior cache → minimal valid cache written with the phone', async () => {
    mockRecover.mockResolvedValue({ success: true, data: [fakeOrder] });
    render(<TrackRecoveryForm />);
    const input = screen.getByLabelText(/phone number/i) as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe(''));
    fireEvent.change(input, { target: { value: '9876543210' } });
    fireEvent.click(screen.getByRole('button', { name: /find my orders/i }));
    await waitFor(() => expect(mockRecover).toHaveBeenCalledWith('9876543210'));
    await waitFor(() => expect(mockRefresh).toHaveBeenCalledTimes(1));
    const raw = localStorage.getItem(CUSTOMER_CACHE_KEY);
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw as string) as Record<string, unknown>;
    expect(parsed.phone).toBe('9876543210');
    expect(parsed.name).toBe('');
    expect(parsed.address).toBe('');
    expect(parsed.lat).toBeNull();
    expect(parsed.lng).toBeNull();
    expect(typeof parsed.savedAt).toBe('number');
  });

  it('success empty → "No orders found for this number." shown, no refresh, no cache phone write', async () => {
    mockRecover.mockResolvedValue({ success: true, data: [] });
    render(<TrackRecoveryForm />);
    const input = screen.getByLabelText(/phone number/i) as HTMLInputElement;
    await waitFor(() => expect(input.value).toBe(''));
    fireEvent.change(input, { target: { value: '9876543210' } });
    fireEvent.click(screen.getByRole('button', { name: /find my orders/i }));
    await waitFor(() => expect(mockRecover).toHaveBeenCalledWith('9876543210'));
    expect(await screen.findByText('No orders found for this number.')).toBeInTheDocument();
    expect(screen.getByText('No orders found for this number.')).toHaveAttribute('role', 'alert');
    expect(mockRefresh).not.toHaveBeenCalled();
    expect(localStorage.getItem(CUSTOMER_CACHE_KEY)).toBeNull();
  });

  it('rate-limit error → error shown via alert', async () => {
    mockRecover.mockResolvedValue({
      success: false,
      error: 'Too many attempts. Try again in a minute.',
    });
    render(<TrackRecoveryForm />);
    const input = screen.getByLabelText(/phone number/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '9876543210' } });
    fireEvent.click(screen.getByRole('button', { name: /find my orders/i }));
    await waitFor(() => expect(mockRecover).toHaveBeenCalledWith('9876543210'));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Too many attempts. Try again in a minute.');
  });

  it('client-side invalid phone does not call the action', async () => {
    render(<TrackRecoveryForm />);
    const input = screen.getByLabelText(/phone number/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '123' } });
    fireEvent.click(screen.getByRole('button', { name: /find my orders/i }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(mockRecover).not.toHaveBeenCalled();
    expect(mockRefresh).not.toHaveBeenCalled();
  });
});
