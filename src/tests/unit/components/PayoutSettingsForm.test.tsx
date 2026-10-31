import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  mockGetAppSettings: vi.fn(),
  mockUpdateAppSettings: vi.fn(),
  mockPush: vi.fn(),
}));

vi.mock('@/app/actions/settingsActions', () => ({
  getAppSettings: mocks.mockGetAppSettings,
  updateAppSettings: mocks.mockUpdateAppSettings,
}));

vi.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({ push: mocks.mockPush }),
}));

import PayoutSettingsForm from '@/components/admin/PayoutSettingsForm';

describe('PayoutSettingsForm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockGetAppSettings.mockResolvedValue({
      success: true,
      data: { rider_pay_up_to_2_km: 30, rider_pay_up_to_3_5_km: 40, rider_pay_per_km: 12 },
    });
    mocks.mockUpdateAppSettings.mockResolvedValue({ success: true });
  });

  it('loads and saves the three payout fields', async () => {
    render(<PayoutSettingsForm />);

    const upTo2 = await screen.findByLabelText('Payout up to 2 km') as HTMLInputElement;
    expect(upTo2.value).toBe('30');

    fireEvent.change(upTo2, { target: { value: '35' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save payout' }));

    await waitFor(() => {
      expect(mocks.mockUpdateAppSettings).toHaveBeenCalledWith({
        rider_pay_up_to_2_km: 35,
        rider_pay_up_to_3_5_km: 40,
        rider_pay_per_km: 12,
      });
    });
    expect(mocks.mockPush).toHaveBeenCalledWith('Rider payout saved.', 'success');
  });

  it('shows the cliff error and writes nothing', async () => {
    render(<PayoutSettingsForm />);

    const perKm = await screen.findByLabelText('Per-km rate above 3.5 km');
    fireEvent.change(perKm, { target: { value: '11' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save payout' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('at least ₹12/km');
    expect(mocks.mockUpdateAppSettings).not.toHaveBeenCalled();
  });
});
