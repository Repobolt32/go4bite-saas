import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  getRestaurantSettings: vi.fn(),
  updateDeliveryRate: vi.fn(),
  updateRiderBaseRate: vi.fn(),
  updateOperatingHours: vi.fn(),
  push: vi.fn(),
}));

vi.mock('@/app/actions/ownerActions', () => ({
  getRestaurantSettings: mocks.getRestaurantSettings,
  updateDeliveryRate: mocks.updateDeliveryRate,
  updateRiderBaseRate: mocks.updateRiderBaseRate,
  updateOperatingHours: mocks.updateOperatingHours,
}));
vi.mock('@/components/ui/ToastProvider', () => ({ useToast: () => ({ push: mocks.push }) }));

import DeliverySettingsForm from '@/components/admin/DeliverySettingsForm';

describe('DeliverySettingsForm (#148 customer vs rider rate split)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getRestaurantSettings.mockResolvedValue({
      success: true,
      data: {
        delivery_rate_per_km: 18,
        rider_base_rate_per_km: 14,
        open_time: '09:00:00',
        close_time: '22:00:00',
      },
    });
    mocks.updateDeliveryRate.mockResolvedValue({ success: true, data: { ratePerKm: 18 } });
    mocks.updateRiderBaseRate.mockResolvedValue({ success: true, data: { ratePerKm: 14 } });
    mocks.updateOperatingHours.mockResolvedValue({ success: true });
  });

  it('loads separate customer and rider rates and normalizes HH:MM:SS → HH:MM', async () => {
    render(<DeliverySettingsForm />);
    await waitFor(() => expect(screen.getByLabelText('Opens at')).toHaveValue('09:00'));
    expect(screen.getByLabelText('Closes at')).toHaveValue('22:00');
    expect(screen.getByLabelText(/Customer delivery charge/i)).toHaveValue(18);
    expect(screen.getByLabelText(/Rider base pay/i)).toHaveValue(14);
  });

  it('renders a live customer-vs-rider gap preview as rates change', async () => {
    render(<DeliverySettingsForm />);
    const customerInput = await screen.findByLabelText(/Customer delivery charge/i);
    const riderInput = screen.getByLabelText(/Rider base pay/i);
    await waitFor(() => expect(customerInput).toHaveValue(18));

    fireEvent.change(customerInput, { target: { value: '12' } });
    fireEvent.change(riderInput, { target: { value: '16' } });

    // At 2 km: customer pays ₹24, rider earns ₹32 -> owner-funded gap ₹8
    const preview = screen.getByTestId('delivery-gap-preview');
    expect(preview).toHaveTextContent(/2 km/i);
    expect(preview).toHaveTextContent('₹24');
    expect(preview).toHaveTextContent('₹32');
    expect(preview).toHaveTextContent(/gap/i);
    expect(preview).toHaveTextContent('₹8');
  });

  it('validates both rates inline without calling the server', async () => {
    render(<DeliverySettingsForm />);
    const customerRate = await screen.findByLabelText(/Customer delivery charge/i);
    await waitFor(() => expect(customerRate).toHaveValue(18));
    fireEvent.change(customerRate, { target: { value: '0' } });
    const form = screen.getByRole('button', { name: /save delivery settings/i }).closest('form');
    if (!form) throw new Error('form missing');
    fireEvent.submit(form);
    await waitFor(() => expect(screen.getByText(/whole rupee/i)).toBeVisible());
    expect(mocks.updateDeliveryRate).not.toHaveBeenCalled();
    expect(mocks.updateRiderBaseRate).not.toHaveBeenCalled();

    fireEvent.change(customerRate, { target: { value: '18' } });
    fireEvent.change(screen.getByLabelText(/Rider base pay/i), { target: { value: '1001' } });
    fireEvent.submit(form);
    await waitFor(() => expect(screen.getByText(/1 and ₹1,?000/i)).toBeVisible());
    expect(mocks.updateDeliveryRate).not.toHaveBeenCalled();
    expect(mocks.updateRiderBaseRate).not.toHaveBeenCalled();
  });

  it('saves customer rate, rider rate, then hours and toasts once', async () => {
    render(<DeliverySettingsForm />);
    await waitFor(() => expect(screen.getByLabelText('Opens at')).toHaveValue('09:00'));
    fireEvent.change(screen.getByLabelText(/Customer delivery charge/i), { target: { value: '20' } });
    fireEvent.change(screen.getByLabelText(/Rider base pay/i), { target: { value: '15' } });
    fireEvent.click(screen.getByRole('button', { name: /save delivery settings/i }));
    await waitFor(() => expect(mocks.updateDeliveryRate).toHaveBeenCalledWith(20));
    expect(mocks.updateRiderBaseRate).toHaveBeenCalledWith(15);
    expect(mocks.updateOperatingHours).toHaveBeenCalledWith('09:00', '22:00');
    expect(mocks.push).toHaveBeenCalledWith(expect.stringMatching(/saved/i), 'success');
  });

  it('blocks saving and shows a load error when settings cannot be read', async () => {
    mocks.getRestaurantSettings.mockResolvedValue({ success: false, error: 'Database unreachable' });
    render(<DeliverySettingsForm />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not load current delivery settings/i);
    const save = screen.getByRole('button', { name: /save delivery settings/i });
    expect(save).toBeDisabled();
    expect(mocks.updateDeliveryRate).not.toHaveBeenCalled();
    expect(mocks.updateRiderBaseRate).not.toHaveBeenCalled();
    expect(mocks.updateOperatingHours).not.toHaveBeenCalled();
  });
});
