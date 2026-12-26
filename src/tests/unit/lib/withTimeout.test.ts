import { describe, it, expect, vi } from 'vitest';
import { TimeoutError, withTimeout, withAbortTimeout } from '@/lib/withTimeout';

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

describe('withAbortTimeout', () => {
  it('resolves with the value when run settles before timeout and cleans up listener', async () => {
    vi.useFakeTimers();
    try {
      const parent = new AbortController();
      const removeSpy = vi.spyOn(parent.signal, 'removeEventListener');
      let receivedSignal: AbortSignal | undefined;

      const value = await withAbortTimeout(
        async (signal) => {
          receivedSignal = signal;
          return 'history-ok';
        },
        5_000,
        'history read',
        parent.signal,
      );

      expect(value).toBe('history-ok');
      expect(receivedSignal).toBeInstanceOf(AbortSignal);
      expect(receivedSignal?.aborted).toBe(false);
      expect(removeSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('aborts the internal signal with TimeoutError and rejects after ms', async () => {
    vi.useFakeTimers();
    try {
      let observedSignal: AbortSignal | undefined;
      const pending = withAbortTimeout(
        (signal) => {
          observedSignal = signal;
          return new Promise<string>(() => {});
        },
        8_000,
        'rider 24h history',
      );

      expect(observedSignal?.aborted).toBe(false);
      const expectation = expect(pending).rejects.toBeInstanceOf(TimeoutError);
      await vi.advanceTimersByTimeAsync(8_000);
      await expectation;
      expect(observedSignal?.aborted).toBe(true);
      expect(observedSignal?.reason).toBeInstanceOf(TimeoutError);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects with TimeoutError even when run rejects synchronously with AbortError on abort', async () => {
    vi.useFakeTimers();
    try {
      let observedSignal: AbortSignal | undefined;
      const pending = withAbortTimeout(
        (signal) => {
          observedSignal = signal;
          return new Promise<string>((_resolve, reject) => {
            signal.addEventListener(
              'abort',
              () => reject(new DOMException('The operation was aborted.', 'AbortError')),
              { once: true },
            );
          });
        },
        8_000,
        'rider earnings history',
      );

      const expectation = expect(pending).rejects.toBeInstanceOf(TimeoutError);
      await vi.advanceTimersByTimeAsync(8_000);
      await expectation;
      expect(observedSignal?.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects immediately with AbortError when parentSignal is already aborted', async () => {
    const parent = new AbortController();
    parent.abort();
    const run = vi.fn();

    await expect(
      withAbortTimeout(run, 8_000, 'rider 24h history', parent.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(run).not.toHaveBeenCalled();
  });

  it('forwards parentSignal abort, rejects with AbortError, and ignores stale late resolution/rejection', async () => {
    vi.useFakeTimers();
    try {
      const parent = new AbortController();
      let observedSignal: AbortSignal | undefined;
      let resolveLate!: (val: string) => void;

      const pending = withAbortTimeout(
        (signal) => {
          observedSignal = signal;
          return new Promise<string>((resolve) => {
            resolveLate = resolve;
          });
        },
        8_000,
        'rider 24h history',
        parent.signal,
      );

      const expectation = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      parent.abort();
      await expectation;
      expect(observedSignal?.aborted).toBe(true);

      // Late resolution after abort must not throw or leak unhandled state.
      resolveLate('stale-data');
      await Promise.resolve();
    } finally {
      vi.useRealTimers();
    }
  });

  it('swallows late rejections after timeout or abort and cleans up parent listener on run error', async () => {
    vi.useFakeTimers();
    try {
      const parent = new AbortController();
      const removeSpy = vi.spyOn(parent.signal, 'removeEventListener');

      await expect(
        withAbortTimeout(
          () => Promise.reject(new Error('network down')),
          8_000,
          'rider 24h history',
          parent.signal,
        ),
      ).rejects.toThrow('network down');
      expect(removeSpy).toHaveBeenCalledTimes(1);

      let rejectLate!: (err: Error) => void;
      const pending = withAbortTimeout(
        () =>
          new Promise<string>((_resolve, reject) => {
            rejectLate = reject;
          }),
        1_000,
        'late abort',
        parent.signal,
      );
      const expectation = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      parent.abort();
      await expectation;

      rejectLate(new Error('late failure after abort'));
      await Promise.resolve();
    } finally {
      vi.useRealTimers();
    }
  });
});
