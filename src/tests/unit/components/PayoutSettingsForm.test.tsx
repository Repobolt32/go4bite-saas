import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';

import PayoutSettingsForm from '@/components/admin/PayoutSettingsForm';

describe('PayoutSettingsForm (#148)', () => {
  it('explains that rider base pay is configured independently under Delivery & fees', () => {
    render(<PayoutSettingsForm />);
    expect(screen.getByText(/rider base pay is configured independently/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /delivery & fees/i })).toHaveAttribute(
      'href',
      '/admin/settings?tab=delivery',
    );
  });

  it('has no separate payout form to submit', () => {
    render(<PayoutSettingsForm />);
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
