import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  getRestaurantSettings: vi.fn(),
  updateDeliveryRate: vi.fn(),
  updateOperatingHours: vi.fn(),
  push: vi.fn(),
}));

vi.mock('@/app/actions/ownerActions', () => ({
  getRestaurantSettings: mocks.getRestaurantSettings,
  updateDeliveryRate: mocks.updateDeliveryRate,
  updateOperatingHours: mocks.updateOperatingHours,
}));
vi.mock('@/components/ui/ToastProvider', () => ({ useToast: () => ({ push: mocks.push }) }));

import DeliverySettingsForm from '@/components/admin/DeliverySettingsForm';

describe('DeliverySettingsForm (S2-02 tenant rate)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getRestaurantSettings.mockResolvedValue({
      success: true,
      data: { delivery_rate_per_km: 18, open_time: '09:00:00', close_time: '22:00:00' },
    });
    mocks.updateDeliveryRate.mockResolvedValue({ success: true, data: { ratePerKm: 18 } });
    mocks.updateOperatingHours.mockResolvedValue({ success: true });
  });

  it('loads the tenant rate and normalizes HH:MM:SS → HH:MM into the inputs', async () => {
    render(<DeliverySettingsForm />);
    await waitFor(() => expect(screen.getByLabelText('Opens at')).toHaveValue('09:00'));
    expect(screen.getByLabelText('Closes at')).toHaveValue('22:00');
    expect(screen.getByLabelText('Delivery rate per started km')).toHaveValue(18);
  });

  it('shows an inline validation error without calling the server', async () => {
    render(<DeliverySettingsForm />);
    const rate = await screen.findByLabelText('Delivery rate per started km');
    await waitFor(() => expect(rate).toHaveValue(18));
    fireEvent.change(rate, { target: { value: '0' } });
    const form = screen.getByRole('button', { name: /save delivery settings/i }).closest('form');
    if (!form) throw new Error('form missing');
    fireEvent.submit(form);
    await waitFor(() => expect(screen.getByText(/whole rupee/i)).toBeVisible());
    expect(mocks.updateDeliveryRate).not.toHaveBeenCalled();
    expect(mocks.updateOperatingHours).not.toHaveBeenCalled();
  });

  it('saves the tenant rate then hours and toasts once', async () => {
    render(<DeliverySettingsForm />);
    await waitFor(() => expect(screen.getByLabelText('Opens at')).toHaveValue('09:00'));
    fireEvent.change(screen.getByLabelText('Delivery rate per started km'), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: /save delivery settings/i }));
    await waitFor(() => expect(mocks.updateDeliveryRate).toHaveBeenCalledWith(20));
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
    expect(mocks.updateOperatingHours).not.toHaveBeenCalled();
  });
});
