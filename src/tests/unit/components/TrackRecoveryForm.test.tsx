import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import TrackRecoveryForm from '@/components/track/TrackRecoveryForm';

describe('TrackRecoveryForm', () => {
  it('shows session-only guidance with no phone input or submit control', () => {
    const { container } = render(<TrackRecoveryForm />);

    expect(screen.getByText(/device you ordered from/i)).toBeInTheDocument();
    expect(screen.getByText(/call the restaurant/i)).toBeInTheDocument();
    expect(container.querySelectorAll('input').length).toBe(0);
    expect(container.querySelectorAll('button').length).toBe(0);
    expect(container.querySelector('form')).toBeNull();
  });
});
