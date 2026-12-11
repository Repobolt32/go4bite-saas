import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import OrderSettingsForm from '@/components/admin/OrderSettingsForm';
import {
  getRestaurantSettings,
  updateAutoRejectMinutes,
  updateCancellationPolicy,
  updateMinOrderAmount,
} from '@/app/actions/ownerActions';

const mockPush = vi.hoisted(() => vi.fn());

vi.mock('@/app/actions/ownerActions', () => ({
  getRestaurantSettings: vi.fn(),
  updateAutoRejectMinutes: vi.fn(),
  updateCancellationPolicy: vi.fn(),
  updateMinOrderAmount: vi.fn(),
}));

vi.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({ push: mockPush }),
}));

describe('OrderSettingsForm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRestaurantSettings).mockResolvedValue({
      success: true,
      data: {
        auto_reject_minutes: 15,
        cancellation_fee_type: 'percentage',
        cancellation_fee: 25,
        min_order_amount: 199,
      },
    } as never);
    vi.mocked(updateAutoRejectMinutes).mockResolvedValue({ success: true });
    vi.mocked(updateCancellationPolicy).mockResolvedValue({
      success: true,
      data: { type: 'percentage', value: 25 },
    });
    vi.mocked(updateMinOrderAmount).mockResolvedValue({ success: true });
  });

  it('loads and round-trips the cancellation fee type + value', async () => {
    render(<OrderSettingsForm />);

    expect(screen.getByRole('heading', { name: 'Order handling' })).toBeInTheDocument();
    expect(screen.getByText(/COD orders are confirmed immediately/i)).toBeInTheDocument();

    const autoReject = await screen.findByLabelText('Auto-reject after minutes');
    const feeType = await screen.findByLabelText('Cancellation fee type');
    const fee = await screen.findByLabelText('Cancellation fee');
    const min = await screen.findByLabelText('Minimum order value');

    await waitFor(() => {
      expect(autoReject).toHaveValue(15);
      expect(feeType).toHaveValue('percentage');
      expect(fee).toHaveValue(25);
      expect(min).toHaveValue(199);
    });

    fireEvent.change(feeType, { target: { value: 'flat' } });
    fireEvent.change(fee, { target: { value: '30' } });
    fireEvent.change(min, { target: { value: '200' } });
    fireEvent.click(screen.getByRole('button', { name: /save order settings/i }));

    await waitFor(() => {
      expect(updateAutoRejectMinutes).toHaveBeenCalledWith(15);
      expect(updateCancellationPolicy).toHaveBeenCalledWith('flat', 30);
      expect(updateMinOrderAmount).toHaveBeenCalledWith(200);
    });
    expect(mockPush).toHaveBeenCalledWith('Order settings saved.', 'success');
  });

  it('keeps the percentage type from the stored settings', async () => {
    render(<OrderSettingsForm />);

    const feeType = await screen.findByLabelText('Cancellation fee type');
    const fee = await screen.findByLabelText('Cancellation fee');
    await waitFor(() => {
      expect(feeType).toHaveValue('percentage');
      expect(fee).toHaveValue(25);
    });

    fireEvent.change(fee, { target: { value: '40' } });
    fireEvent.click(screen.getByRole('button', { name: /save order settings/i }));

    await waitFor(() => {
      expect(updateCancellationPolicy).toHaveBeenCalledWith('percentage', 40);
    });
  });

  it('rejects a percentage above 100 without calling the server', async () => {
    render(<OrderSettingsForm />);

    const fee = await screen.findByLabelText('Cancellation fee');
    await waitFor(() => expect(fee).toHaveValue(25));

    fireEvent.change(fee, { target: { value: '101' } });
    fireEvent.submit(fee.closest('form')!);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Cancellation percentage must be between 0 and 100.',
    );
    expect(updateCancellationPolicy).not.toHaveBeenCalled();
    expect(updateAutoRejectMinutes).not.toHaveBeenCalled();
  });

  it('shows an error alert and skips success toast when any save action returns failure', async () => {
    vi.mocked(updateMinOrderAmount).mockResolvedValueOnce({
      success: false,
      error: 'Invalid minimum order value',
    });

    render(<OrderSettingsForm />);
    const min = await screen.findByLabelText('Minimum order value');
    await waitFor(() => expect(min).toHaveValue(199));

    fireEvent.click(screen.getByRole('button', { name: /save order settings/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid minimum order value');
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('shows an error alert when saving throws an unexpected error', async () => {
    vi.mocked(updateCancellationPolicy).mockRejectedValueOnce(new Error('Network down'));

    render(<OrderSettingsForm />);
    const fee = await screen.findByLabelText('Cancellation fee');
    await waitFor(() => expect(fee).toHaveValue(25));

    fireEvent.click(screen.getByRole('button', { name: /save order settings/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/failed to save order settings/i);
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('shows a load error when reading settings fails', async () => {
    vi.mocked(getRestaurantSettings).mockResolvedValueOnce({
      success: false,
      error: 'Database unreachable',
    });

    render(<OrderSettingsForm />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Database unreachable');
  });

  it('disables saving after a failed load so defaults cannot overwrite stored settings', async () => {
    vi.mocked(getRestaurantSettings).mockResolvedValueOnce({
      success: false,
      error: 'Database unreachable',
    });

    render(<OrderSettingsForm />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Database unreachable');
    const save = screen.getByRole('button', { name: /save order settings/i });
    expect(save).toBeDisabled();

    // Even a direct form submit must not write the fail-open defaults.
    fireEvent.submit(save.closest('form')!);
    expect(updateAutoRejectMinutes).not.toHaveBeenCalled();
    expect(updateCancellationPolicy).not.toHaveBeenCalled();
    expect(updateMinOrderAmount).not.toHaveBeenCalled();
  });

  it('defaults an unset auto-reject window to 30 minutes', async () => {
    vi.mocked(getRestaurantSettings).mockResolvedValueOnce({
      success: true,
      data: {
        auto_reject_minutes: null,
        cancellation_fee_type: null,
        cancellation_fee: null,
        min_order_amount: null,
      },
    } as never);

    render(<OrderSettingsForm />);

    const autoReject = await screen.findByLabelText('Auto-reject after minutes');
    await waitFor(() => expect(autoReject).toHaveValue(30));
  });

  it('defaults a missing cancellation policy to percentage 40', async () => {
    vi.mocked(getRestaurantSettings).mockResolvedValueOnce({
      success: true,
      data: {
        auto_reject_minutes: 5,
        cancellation_fee_type: null,
        cancellation_fee: null,
        min_order_amount: null,
      },
    } as never);

    render(<OrderSettingsForm />);

    const feeType = await screen.findByLabelText('Cancellation fee type');
    const fee = await screen.findByLabelText('Cancellation fee');
    await waitFor(() => {
      expect(feeType).toHaveValue('percentage');
      expect(fee).toHaveValue(40);
    });
  });

  it('blocks submitting a blank or negative fee', async () => {
    vi.mocked(getRestaurantSettings).mockResolvedValueOnce({
      success: true,
      data: {
        auto_reject_minutes: 5,
        cancellation_fee_type: 'flat',
        cancellation_fee: 0,
        min_order_amount: 0,
      },
    } as never);

    render(<OrderSettingsForm />);
    const fee = await screen.findByLabelText('Cancellation fee');
    const min = await screen.findByLabelText('Minimum order value');
    await waitFor(() => {
      expect(fee).toHaveValue(0);
      expect(min).toHaveValue(0);
    });

    fireEvent.change(fee, { target: { value: '' } });
    fireEvent.submit(fee.closest('form')!);

    expect(await screen.findByRole('alert')).toHaveTextContent('Cancellation fee must be 0 or greater.');
    expect(updateAutoRejectMinutes).not.toHaveBeenCalled();
    expect(updateCancellationPolicy).not.toHaveBeenCalled();
    expect(updateMinOrderAmount).not.toHaveBeenCalled();
  });
});
