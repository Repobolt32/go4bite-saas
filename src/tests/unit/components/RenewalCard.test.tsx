import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import RenewalCard from '@/components/admin/RenewalCard';

describe('RenewalCard', () => {
  it('asks for ₹999 with a UPI deep link when UPI is configured', () => {
    render(<RenewalCard upiId="owner@upi" platformWhatsApp="919999999999" />);
    expect(screen.getAllByText(/₹999/).length).toBeGreaterThan(0);
    const upi = screen.getByTestId('upi-link');
    const href = upi.getAttribute('href') ?? '';
    expect(href).toContain('upi://pay?pa=');
    expect(href).toContain('am=999');
    expect(href).toContain('owner');
  });

  it('offers WhatsApp renewal when platform whatsapp is set', () => {
    render(<RenewalCard upiId="" platformWhatsApp="919999999999" />);
    const wa = screen.getByTestId('wa-link');
    expect(wa.getAttribute('href')).toContain('https://wa.me/919999999999');
    expect(wa.getAttribute('href')).toContain(encodeURIComponent('renew'));
  });

  it('renders without links when neither is configured', () => {
    render(<RenewalCard upiId="" platformWhatsApp="" />);
    expect(screen.getAllByText(/trial (has )?ended|subscription/i).length).toBeGreaterThan(0);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});
