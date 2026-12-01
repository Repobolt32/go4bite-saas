import { describe, it, expect, vi } from 'vitest';
import { TimeoutError, withTimeout } from '@/lib/withTimeout';

describe('withTimeout', () => {
  it('resolves with the value when the promise settles first', async () => {
    await expect(withTimeout(Promise.resolve('ok'), 50, 'test read')).resolves.toBe('ok');
  });

  it('rejects with TimeoutError when the promise does not settle in time', async () => {
    vi.useFakeTimers();
    try {
      const pending = withTimeout(new Promise<never>(() => {}), 1_000, 'rider stats');
      const expectation = expect(pending).rejects.toBeInstanceOf(TimeoutError);
      await vi.advanceTimersByTimeAsync(1_000);
      await expectation;
    } finally {
      vi.useRealTimers();
    }
  });

  it('swallows a late rejection from the abandoned promise', async () => {
    vi.useFakeTimers();
    try {
      let rejectLate!: (error: Error) => void;
      const late = new Promise<string>((_resolve, reject) => {
        rejectLate = reject;
      });
      const pending = withTimeout(late, 1_000, 'late read');
      const expectation = expect(pending).rejects.toBeInstanceOf(TimeoutError);
      await vi.advanceTimersByTimeAsync(1_000);
      await expectation;

      // If the helper left this rejection unhandled, Vitest fails the file.
      rejectLate(new Error('late failure'));
      await Promise.resolve();
    } finally {
      vi.useRealTimers();
    }
  });
});
