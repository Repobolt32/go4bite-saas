import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';

import PayoutSettingsForm from '@/components/admin/PayoutSettingsForm';

describe('PayoutSettingsForm (S2-02)', () => {
  it('explains that rider pay equals the customer delivery fee', () => {
    render(<PayoutSettingsForm />);
    expect(screen.getByText(/rider's pay equals the customer's delivery fee/i)).toBeInTheDocument();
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
