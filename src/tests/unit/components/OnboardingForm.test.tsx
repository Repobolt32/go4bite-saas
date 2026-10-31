import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const provision = vi.fn();
vi.mock('@/app/actions/onboardingActions', () => ({
  provisionRestaurant: (...a: unknown[]) => provision(...a),
}));

import OnboardingForm from '@/components/setup/OnboardingForm';

function fillMinimalForm() {
  fireEvent.change(screen.getByLabelText(/restaurant name/i), { target: { value: 'Spice Garden' } });
  fireEvent.change(screen.getByLabelText(/tagline/i), { target: { value: 'Fresh' } });
  fireEvent.change(screen.getByLabelText(/city/i), { target: { value: 'Pune' } });
  fireEvent.change(screen.getByLabelText(/phone/i), { target: { value: '+919812345678' } });
  fireEvent.change(screen.getByLabelText(/address/i), { target: { value: '12 MG Road, Pune' } });
  fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'owner@spicegarden.in' } });
  // Maps keys are required since T-6 (Supabase fields already have defaults).
  fireEvent.change(screen.getByLabelText(/google maps server key/i), { target: { value: 'maps-server-key' } });
  fireEvent.change(screen.getByLabelText(/google maps browser key/i), { target: { value: 'maps-browser-key' } });
  // latitude/longitude via MapPinPicker fallback
  fireEvent.change(screen.getByLabelText(/latitude/i), { target: { value: '18.52' } });
  fireEvent.change(screen.getByLabelText(/longitude/i), { target: { value: '73.85' } });
  fireEvent.change(screen.getByLabelText(/setup token/i), { target: { value: 'tok' } });
}

describe('OnboardingForm', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows field errors for invalid input without calling the action', async () => {
    render(<OnboardingForm />);
    fireEvent.click(screen.getByRole('button', { name: /create/i }));
    await waitFor(() => expect(screen.queryByText(/invalid fields/i)).toBeInTheDocument());
    expect(provision).not.toHaveBeenCalled();
  });

  it('submits valid input and shows the success card with the clone command', async () => {
    provision.mockResolvedValue({
      success: true,
      data: { slug: 'spice-garden', cloneCommand: 'npm run clone -- spice-garden', expiryDate: '2026-10-09', menuItems: 6, adminPassword: 'generated-pass-1234' },
    });
    render(<OnboardingForm />);
    fillMinimalForm();
    fireEvent.click(screen.getByRole('button', { name: /create/i }));
    await waitFor(() => expect(provision).toHaveBeenCalled());
    expect(await screen.findByText(/npm run clone -- spice-garden/i)).toBeInTheDocument();
    expect(await screen.findByText(/generated-pass-1234/i)).toBeInTheDocument();
  });

  it('surfaces action errors', async () => {
    provision.mockResolvedValue({ success: false, error: 'Invalid setup token.' });
    render(<OnboardingForm />);
    fillMinimalForm();
    fireEvent.click(screen.getByRole('button', { name: /create/i }));
    expect(await screen.findByText(/invalid setup token/i)).toBeInTheDocument();
  });
});
