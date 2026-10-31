import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const saveRestaurantLocation = vi.hoisted(() => vi.fn());

vi.mock('@/app/actions/restaurantProfileActions', () => ({ saveRestaurantLocation }));
vi.mock('@/components/ui/ToastProvider', () => ({ useToast: () => ({ push: vi.fn() }) }));
vi.mock('@/components/setup/MapPinPicker', () => ({
  default: () => <div data-testid="map-pin-picker" />,
}));

import LocationSettingsForm from '@/components/admin/LocationSettingsForm';

beforeEach(() => {
  saveRestaurantLocation.mockReset();
  saveRestaurantLocation.mockResolvedValue({ success: true, data: { lat: 12.97, lng: 77.59 } });
});

describe('LocationSettingsForm', () => {
  it('prefills and saves edited coordinates', async () => {
    render(<LocationSettingsForm initial={{ lat: 12.97, lng: 77.59 }} />);

    const lat = screen.getByLabelText('Restaurant latitude') as HTMLInputElement;
    const lng = screen.getByLabelText('Restaurant longitude') as HTMLInputElement;
    expect(lat.value).toBe('12.97');
    expect(lng.value).toBe('77.59');

    fireEvent.change(lat, { target: { value: '13.01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save location' }));

    await waitFor(() => {
      expect(saveRestaurantLocation).toHaveBeenCalledWith({ lat: 13.01, lng: 77.59 });
    });
    expect(await screen.findByRole('status')).toHaveTextContent(/saved/i);
  });

  it('blocks 0,0 without calling the action', async () => {
    render(<LocationSettingsForm initial={null} />);

    fireEvent.click(screen.getByRole('button', { name: 'Save location' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/valid latitude/i);
    expect(saveRestaurantLocation).not.toHaveBeenCalled();
  });
});
