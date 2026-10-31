import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('framer-motion', () => ({
  motion: {
    div: 'div',
  },
}));

import FloatingCart from '@/components/FloatingCart';

describe('FloatingCart click-through', () => {
  it('lets clicks pass through the fixed full-width strip', () => {
    const { container } = render(<FloatingCart totalItems={0} totalPrice={0} />);
    expect((container.firstElementChild as HTMLElement).className).toContain('pointer-events-none');
  });

  it('keeps the invisible pill non-interactive while the cart is empty', () => {
    render(<FloatingCart totalItems={0} totalPrice={0} />);
    expect(screen.getByRole('link').className).toContain('pointer-events-none');
  });

  it('makes the pill interactive only when it is visible', () => {
    render(<FloatingCart totalItems={2} totalPrice={300} />);
    expect(screen.getByRole('link').className).toContain('pointer-events-auto');
  });
});
