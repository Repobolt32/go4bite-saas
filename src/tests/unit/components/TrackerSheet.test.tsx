import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ReactNode } from 'react';

const dragControls = { start: vi.fn() };

vi.mock('framer-motion', () => ({
  motion: new Proxy(
    {},
    {
      get: () =>
        ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) =>
          <div {...rest}>{children}</div>,
    },
  ),
  useDragControls: () => dragControls,
}));

import TrackerSheet from '@/components/TrackerSheet';

describe('TrackerSheet', () => {
  it('starts collapsed, exposes a labelled toggle, and expands on handle click', async () => {
    render(
      <TrackerSheet expandOnKey="confirmed">
        <p>Sheet content</p>
      </TrackerSheet>,
    );

    const sheet = screen.getByTestId('tracker-sheet');
    expect(sheet).toBeInTheDocument();

    const handle = screen.getByTestId('tracker-sheet-handle');
    expect(handle).toHaveAttribute('aria-controls', 'order-tracker-sheet');
    expect(handle).toHaveAttribute('aria-expanded', 'false');
    expect(sheet).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(handle);
    expect(screen.getByTestId('tracker-sheet-handle')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('tracker-sheet')).toHaveAttribute('aria-expanded', 'true');
  });

  it('auto-expands when expandOnKey changes after mount', () => {
    const { rerender } = render(
      <TrackerSheet expandOnKey="confirmed">
        <p>Sheet content</p>
      </TrackerSheet>,
    );
    expect(screen.getByTestId('tracker-sheet')).toHaveAttribute('aria-expanded', 'false');

    rerender(
      <TrackerSheet expandOnKey="out_for_delivery">
        <p>Sheet content</p>
      </TrackerSheet>,
    );
    expect(screen.getByTestId('tracker-sheet')).toHaveAttribute('aria-expanded', 'true');
  });

  it('does not auto-expand on the initial expandOnKey', () => {
    render(
      <TrackerSheet expandOnKey="confirmed">
        <p>Sheet content</p>
      </TrackerSheet>,
    );
    expect(screen.getByTestId('tracker-sheet')).toHaveAttribute('aria-expanded', 'false');
  });
});
