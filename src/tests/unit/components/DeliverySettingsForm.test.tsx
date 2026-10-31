import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  getAppSettings: vi.fn(),
  getRestaurantSettings: vi.fn(),
  updateAppSettings: vi.fn(),
  updateOperatingHours: vi.fn(),
  push: vi.fn(),
}));

vi.mock('@/app/actions/settingsActions', () => ({ getAppSettings: mocks.getAppSettings, updateAppSettings: mocks.updateAppSettings }));
vi.mock('@/app/actions/ownerActions', () => ({ getRestaurantSettings: mocks.getRestaurantSettings, updateOperatingHours: mocks.updateOperatingHours }));
vi.mock('@/components/ui/ToastProvider', () => ({ useToast: () => ({ push: mocks.push }) }));

import DeliverySettingsForm from '@/components/admin/DeliverySettingsForm';

describe('DeliverySettingsForm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAppSettings.mockResolvedValue({
      success: true,
      data: { delivery_fee_upto_2_km: 30, delivery_fee_upto_3_km: 35, delivery_fee_upto_5_km: 45, delivery_fee_after_5_base: 15, delivery_fee_after_5_per_km: 7 },
    });
    mocks.getRestaurantSettings.mockResolvedValue({
      success: true,
      data: { open_time: '09:00:00', close_time: '22:00:00' },
    });
  });

  it('loads current fees and normalizes HH:MM:SS → HH:MM into the inputs', async () => {
    render(<DeliverySettingsForm />);
    await waitFor(() => expect(screen.getByLabelText('Opens at')).toHaveValue('09:00'));
    expect(screen.getByLabelText('Closes at')).toHaveValue('22:00');
    expect(screen.getByLabelText('Delivery fee up to 3 km')).toHaveValue(35);
  });

  it('shows the inline non-monotonic error without calling the server', async () => {
    render(<DeliverySettingsForm />);
    const upTo2 = await screen.findByLabelText('Delivery fee up to 2 km');
    await waitFor(() => expect(upTo2).toHaveValue(30));
    fireEvent.change(upTo2, { target: { value: '90' } });
    fireEvent.click(screen.getByRole('button', { name: /save delivery settings/i }));
    await waitFor(() => expect(screen.getByText(/non-decreasing|increas/i)).toBeVisible());
    expect(mocks.updateAppSettings).not.toHaveBeenCalled();
    expect(mocks.updateOperatingHours).not.toHaveBeenCalled();
  });

  it('saves fees then hours and toasts both', async () => {
    mocks.updateAppSettings.mockResolvedValue({ success: true });
    mocks.updateOperatingHours.mockResolvedValue({ success: true });
    render(<DeliverySettingsForm />);
    await waitFor(() => expect(screen.getByLabelText('Opens at')).toHaveValue('09:00'));
    fireEvent.click(screen.getByRole('button', { name: /save delivery settings/i }));
    await waitFor(() => expect(mocks.updateAppSettings).toHaveBeenCalledWith({
      delivery_fee_upto_2_km: 30, delivery_fee_upto_3_km: 35, delivery_fee_upto_5_km: 45,
      delivery_fee_after_5_base: 15, delivery_fee_after_5_per_km: 7,
    }));
    expect(mocks.updateOperatingHours).toHaveBeenCalledWith('09:00', '22:00');
    expect(mocks.push).toHaveBeenCalledWith(expect.stringMatching(/saved/i), 'success');
  });

  it('blocks saving and shows a load error when settings cannot be read', async () => {
    mocks.getAppSettings.mockResolvedValue({ success: false, error: 'Database unreachable' });
    render(<DeliverySettingsForm />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not load current delivery settings/i);
    const save = screen.getByRole('button', { name: /save delivery settings/i });
    expect(save).toBeDisabled();
    fireEvent.click(save);
    const form = save.closest('form');
    if (form) fireEvent.submit(form);
    expect(mocks.updateAppSettings).not.toHaveBeenCalled();
    expect(mocks.updateOperatingHours).not.toHaveBeenCalled();
  });
});
