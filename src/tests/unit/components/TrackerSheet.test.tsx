import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ReactNode } from 'react';

const dragControls = { start: vi.fn() };
const sheetProps: { current: Record<string, unknown> | null } = { current: null };

vi.mock('framer-motion', () => ({
  motion: new Proxy(
    {},
    {
      get: () =>
        ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) => {
          if (rest['data-testid'] === 'tracker-sheet') sheetProps.current = rest;
          return <div {...rest}>{children}</div>;
        },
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

  it('shows more of the sheet at peek for ready/out_for_delivery (54% peek vs 34%)', () => {
    const originalHeight = window.innerHeight;
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
    try {
      sheetProps.current = null;
      render(
        <TrackerSheet expandOnKey="confirmed">
          <p>Sheet content</p>
        </TrackerSheet>,
      );
      const defaultConstraints = sheetProps.current?.dragConstraints as { bottom: number };
      expect(defaultConstraints.bottom).toBe(432);

      sheetProps.current = null;
      render(
        <TrackerSheet expandOnKey="out_for_delivery">
          <p>Sheet content</p>
        </TrackerSheet>,
      );
      const ofdConstraints = sheetProps.current?.dragConstraints as { bottom: number };
      expect(ofdConstraints.bottom).toBe(272);

      sheetProps.current = null;
      render(
        <TrackerSheet expandOnKey="ready">
          <p>Sheet content</p>
        </TrackerSheet>,
      );
      const readyConstraints = sheetProps.current?.dragConstraints as { bottom: number };
      expect(readyConstraints.bottom).toBe(272);
    } finally {
      Object.defineProperty(window, 'innerHeight', { value: originalHeight, configurable: true });
    }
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
