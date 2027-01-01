import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  getRestaurantSettings: vi.fn(),
  updateDeliveryRate: vi.fn(),
  updateRiderBaseRate: vi.fn(),
  updateReturnPaySettings: vi.fn(),
  updatePeakPaySettings: vi.fn(),
  updateBatchingEnabled: vi.fn(),
  updateOperatingHours: vi.fn(),
  push: vi.fn(),
}));

vi.mock('@/app/actions/ownerActions', () => ({
  getRestaurantSettings: mocks.getRestaurantSettings,
  updateDeliveryRate: mocks.updateDeliveryRate,
  updateRiderBaseRate: mocks.updateRiderBaseRate,
  updateReturnPaySettings: mocks.updateReturnPaySettings,
  updatePeakPaySettings: mocks.updatePeakPaySettings,
  updateBatchingEnabled: mocks.updateBatchingEnabled,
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
        return_pay_enabled: false,
        return_pay_per_km: 3,
        peak_pay_enabled: false,
        peak_pay_start: null,
        peak_pay_end: null,
        peak_pay_amount: 0,
        open_time: '09:00:00',
        close_time: '22:00:00',
      },
    });
    mocks.updateDeliveryRate.mockResolvedValue({ success: true, data: { ratePerKm: 18 } });
    mocks.updateRiderBaseRate.mockResolvedValue({ success: true, data: { ratePerKm: 14 } });
    mocks.updateReturnPaySettings.mockResolvedValue({ success: true, data: { enabled: false, perKmRate: 3 } });
    mocks.updatePeakPaySettings.mockResolvedValue({
      success: true,
      data: { enabled: false, startTime: null, endTime: null, amount: 0 },
    });
    mocks.updateBatchingEnabled.mockResolvedValue({ success: true, data: { enabled: true } });
    mocks.updateOperatingHours.mockResolvedValue({ success: true });
  });

  it('loads separate customer and rider rates and normalizes HH:MM:SS → HH:MM', async () => {
    render(<DeliverySettingsForm />);
    await waitFor(() => expect(screen.getByLabelText('Opens at')).toHaveValue('09:00'));
    expect(screen.getByLabelText('Closes at')).toHaveValue('22:00');
    expect(screen.getByLabelText(/Customer delivery charge/i)).toHaveValue(18);
    expect(screen.getByLabelText(/Rider base pay/i)).toHaveValue(14);
    expect(screen.getByLabelText('Enable return pay')).not.toBeChecked();
    expect(screen.getByLabelText('Return pay rate (₹/km)')).toHaveValue(3);
    expect(screen.getByLabelText('Enable peak pay')).not.toBeChecked();
    expect(screen.getByLabelText('Peak pay start time')).toHaveValue('');
    expect(screen.getByLabelText('Peak pay end time')).toHaveValue('');
    expect(screen.getByLabelText('Peak pay amount (₹/order)')).toHaveValue(0);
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

  it('saves customer rate, rider rate, return pay, then hours and toasts once', async () => {
    render(<DeliverySettingsForm />);
    await waitFor(() => expect(screen.getByLabelText('Opens at')).toHaveValue('09:00'));
    fireEvent.change(screen.getByLabelText(/Customer delivery charge/i), { target: { value: '20' } });
    fireEvent.change(screen.getByLabelText(/Rider base pay/i), { target: { value: '15' } });
    fireEvent.click(screen.getByLabelText('Enable return pay'));
    fireEvent.change(screen.getByLabelText('Return pay rate (₹/km)'), { target: { value: '4' } });

    // At 2 km: customer pays ₹40; rider earns Base ₹30 + Return ₹8 = ₹38 -> Customer margin +₹2
    const preview = screen.getByTestId('delivery-gap-preview');
    expect(preview).toHaveTextContent('Base ₹30 + Return ₹8');
    expect(preview).toHaveTextContent('Rider earns ₹38');

    fireEvent.click(screen.getByRole('button', { name: /save delivery settings/i }));
    await waitFor(() => expect(mocks.updateDeliveryRate).toHaveBeenCalledWith(20));
    expect(mocks.updateDeliveryRate).toHaveBeenCalledWith(20);
    expect(mocks.updateRiderBaseRate).toHaveBeenCalledWith(15);
    expect(mocks.updateReturnPaySettings).toHaveBeenCalledWith({ enabled: true, perKmRate: 4 });
    expect(mocks.updatePeakPaySettings).toHaveBeenCalledWith({
      enabled: false,
      startTime: null,
      endTime: null,
      amount: 0,
    });
    expect(mocks.updateOperatingHours).toHaveBeenCalledWith('09:00', '22:00');
    expect(mocks.push).toHaveBeenCalledWith(expect.stringMatching(/saved/i), 'success');
  });

  it('toggles peak pay, updates live preview with base + return + peak, and persists peak pay settings', async () => {
    render(<DeliverySettingsForm />);
    const peakToggle = await screen.findByLabelText('Enable peak pay');
    await waitFor(() => expect(peakToggle).not.toBeChecked());

    fireEvent.click(peakToggle);
    fireEvent.change(screen.getByLabelText('Peak pay start time'), { target: { value: '19:00' } });
    fireEvent.change(screen.getByLabelText('Peak pay end time'), { target: { value: '22:00' } });
    fireEvent.change(screen.getByLabelText('Peak pay amount (₹/order)'), { target: { value: '15' } });

    // At 2 km: customer pays ₹36; rider earns Base ₹28 + Return ₹0 + Peak ₹15 = ₹43 -> gap ₹7
    const preview = screen.getByTestId('delivery-gap-preview');
    expect(preview).toHaveTextContent('Base ₹28 + Return ₹0 + Peak ₹15');
    expect(preview).toHaveTextContent('Rider earns ₹43');

    fireEvent.click(screen.getByRole('button', { name: /save delivery settings/i }));
    await waitFor(() =>
      expect(mocks.updatePeakPaySettings).toHaveBeenCalledWith({
        enabled: true,
        startTime: '19:00',
        endTime: '22:00',
        amount: 15,
      }),
    );
  });

  it('rejects invalid peak pay window or amount inline without calling the server', async () => {
    render(<DeliverySettingsForm />);
    const peakToggle = await screen.findByLabelText('Enable peak pay');
    await waitFor(() => expect(peakToggle).not.toBeChecked());

    fireEvent.click(peakToggle);
    fireEvent.change(screen.getByLabelText('Peak pay start time'), { target: { value: '22:00' } });
    fireEvent.change(screen.getByLabelText('Peak pay end time'), { target: { value: '19:00' } });
    fireEvent.change(screen.getByLabelText('Peak pay amount (₹/order)'), { target: { value: '15' } });
    fireEvent.click(screen.getByRole('button', { name: /save delivery settings/i }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/after start time/i));
    expect(mocks.updatePeakPaySettings).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Peak pay start time'), { target: { value: '19:00' } });
    fireEvent.change(screen.getByLabelText('Peak pay end time'), { target: { value: '22:00' } });
    fireEvent.change(screen.getByLabelText('Peak pay amount (₹/order)'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: /save delivery settings/i }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/1 and ₹1,?000/i));
    expect(mocks.updatePeakPaySettings).not.toHaveBeenCalled();
  });

  it('validates return pay rate inline without calling the server', async () => {
    render(<DeliverySettingsForm />);
    const returnRate = await screen.findByLabelText('Return pay rate (₹/km)');
    await waitFor(() => expect(returnRate).toHaveValue(3));
    fireEvent.change(returnRate, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: /save delivery settings/i }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/1 and ₹1,?000/i));
    expect(mocks.updateReturnPaySettings).not.toHaveBeenCalled();
  });

  it('blocks saving and shows a load error when settings cannot be read', async () => {
    mocks.getRestaurantSettings.mockResolvedValue({ success: false, error: 'Database unreachable' });
    render(<DeliverySettingsForm />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not load current delivery settings/i);
    expect(screen.getByLabelText('Enable return pay')).toBeDisabled();
    expect(screen.getByLabelText('Return pay rate (₹/km)')).toBeDisabled();
    expect(screen.getByLabelText('Enable peak pay')).toBeDisabled();
    expect(screen.getByLabelText('Peak pay start time')).toBeDisabled();
    expect(screen.getByLabelText('Peak pay end time')).toBeDisabled();
    expect(screen.getByLabelText('Peak pay amount (₹/order)')).toBeDisabled();
    const save = screen.getByRole('button', { name: /save delivery settings/i });
    expect(save).toBeDisabled();
    expect(mocks.updateDeliveryRate).not.toHaveBeenCalled();
    expect(mocks.updateRiderBaseRate).not.toHaveBeenCalled();
    expect(mocks.updateReturnPaySettings).not.toHaveBeenCalled();
    expect(mocks.updatePeakPaySettings).not.toHaveBeenCalled();
    expect(mocks.updateBatchingEnabled).not.toHaveBeenCalled();
    expect(mocks.updateOperatingHours).not.toHaveBeenCalled();
  });

  it('loads the Automatic batching switch off, renders helper copy, and saves off/on with the rest of the form', async () => {
    mocks.getRestaurantSettings.mockResolvedValue({
      success: true,
      data: {
        delivery_rate_per_km: 18,
        rider_base_rate_per_km: 14,
        return_pay_enabled: false,
        return_pay_per_km: 3,
        peak_pay_enabled: false,
        peak_pay_start: null,
        peak_pay_end: null,
        peak_pay_amount: 0,
        batching_enabled: false,
        batchingEnabled: false,
        open_time: '09:00:00',
        close_time: '22:00:00',
      },
    });

    render(<DeliverySettingsForm />);
    const toggle = await screen.findByLabelText('Automatic batching');
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(toggle.closest('label')).toHaveTextContent(/riders take one order at a time/i);
    expect(toggle.closest('label')).toHaveTextContent(/first-order dispatch is unchanged/i);
    expect(toggle.closest('label')).toHaveTextContent(/trips already batched continue to completion/i);

    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: /save delivery settings/i }));
    await waitFor(() => expect(mocks.updateBatchingEnabled).toHaveBeenCalledWith(true));
    expect(mocks.updateOperatingHours).toHaveBeenCalledWith('09:00', '22:00');
    expect(mocks.push).toHaveBeenCalledWith(expect.stringMatching(/saved/i), 'success');
  });

  it('defaults Automatic batching to on when the settings row has no flag', async () => {
    render(<DeliverySettingsForm />);
    const toggle = await screen.findByLabelText('Automatic batching');
    await waitFor(() => expect(toggle).toBeChecked());

    fireEvent.click(screen.getByRole('button', { name: /save delivery settings/i }));
    await waitFor(() => expect(mocks.updateBatchingEnabled).toHaveBeenCalledWith(true));
  });

  it('shows an error and stops saving remaining settings when the batching switch save fails', async () => {
    mocks.updateBatchingEnabled.mockResolvedValue({
      success: false,
      error: 'Failed to save automatic batching setting',
    });

    render(<DeliverySettingsForm />);
    const toggle = await screen.findByLabelText('Automatic batching');
    await waitFor(() => expect(toggle).toBeChecked());
    fireEvent.click(toggle);

    fireEvent.click(screen.getByRole('button', { name: /save delivery settings/i }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/failed to save automatic batching setting/i),
    );
    expect(mocks.updateBatchingEnabled).toHaveBeenCalledWith(false);
    expect(mocks.updateOperatingHours).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
  });
});
