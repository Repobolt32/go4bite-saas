import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
    button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => <button {...props}>{children}</button>,
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({ push: vi.fn() }),
}));

vi.mock('@/app/actions/offerActions', () => ({
  createOffer: vi.fn(),
  updateOffer: vi.fn(),
  toggleOffer: vi.fn(),
  deleteOffer: vi.fn(),
}));

import OfferManager from '@/components/admin/OfferManager';

describe('OfferManager discount percent input', () => {
  it('caps the max at 99 because the server rejects 100', () => {
    render(<OfferManager initialOffers={[]} />);

    fireEvent.click(screen.getByRole('button', { name: /add offer/i }));

    const percent = screen.getByLabelText(/discount %/i);
    expect(percent).toHaveAttribute('max', '99');
  });
});
