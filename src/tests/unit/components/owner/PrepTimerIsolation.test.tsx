import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { useState } from 'react';
import PrepTimer from '@/components/owner/PrepTimer';

const renderCount = { current: 0 };

function Harness({ deadline }: { deadline: string }) {
  // eslint-disable-next-line react-hooks/immutability -- test harness render counter (intentional side effect for isolation pin)
  renderCount.current += 1;
  const [, bump] = useState(0);
  return (
    <>
      <button onClick={() => bump((n) => n + 1)}>bump</button>
      <PrepTimer prepDeadline={deadline} />
    </>
  );
}

describe('PrepTimer isolation (BUG-063)', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('ticks re-render the timer, not the parent', async () => {
    vi.useFakeTimers();
    const deadline = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    const { unmount } = render(<Harness deadline={deadline} />);
    const before = renderCount.current;
    expect(screen.getByText(/0[45]:/)).toBeDefined();
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(screen.getByText(/0[45]:/)).toBeDefined();
    expect(renderCount.current).toBe(before); // parent did NOT re-render on the tick
    unmount();
  });
});
