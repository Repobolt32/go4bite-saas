import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import Hero from '@/components/Hero';

describe('Hero', () => {
  it('renders and calls onExplore when the CTA is clicked', () => {
    const onExplore = vi.fn();
    render(<Hero onExplore={onExplore} />);
    fireEvent.click(screen.getByRole('button', { name: /explore menu/i }));
    expect(onExplore).toHaveBeenCalledTimes(1);
  });

  it('uses the env-driven hero alt text (no hardcoded dish names)', () => {
    render(<Hero />);
    expect(screen.getByAltText(/signature dish/i)).toBeInTheDocument();
  });

  it('does not render fabricated social proof (rating/avatars)', () => {
    render(<Hero />);
    expect(screen.queryByText(/verified rating/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/4\.3\/5/)).not.toBeInTheDocument();
  });
});
