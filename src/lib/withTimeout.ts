export class TimeoutError extends Error {
  constructor(label: string, ms: number) {
    super(`${label} timed out after ${ms}ms`);
    this.name = 'TimeoutError';
  }
}

/**
 * Race a promise against a timer. The caller gets a bounded wait; the
 * underlying operation is not cancelled, so a late rejection is swallowed.
 */
export function withTimeout<T>(promise: PromiseLike<T>, ms: number, label: string): Promise<T> {
  const guarded = Promise.resolve(promise);
  guarded.catch(() => {});

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(label, ms)), ms);
  });

  return Promise.race([guarded, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

function toAbortError(reason: unknown): Error {
  if (reason instanceof Error && reason.name === 'AbortError') {
    return reason;
  }
  return new DOMException('The operation was aborted.', 'AbortError');
}

/**
 * Race an abortable operation against a timeout and optional parent AbortSignal.
 * Aborts the internal signal on timeout or parent abort and cleans up timers/listeners.
 */
export function withAbortTimeout<T>(
  run: (signal: AbortSignal) => PromiseLike<T>,
  ms: number,
  label: string,
  parentSignal?: AbortSignal,
): Promise<T> {
  if (parentSignal?.aborted) {
    return Promise.reject(toAbortError(parentSignal.reason));
  }

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onParentAbort: (() => void) | undefined;

  const stop = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const err = new TimeoutError(label, ms);
      reject(err);
      controller.abort(err);
    }, ms);

    if (parentSignal) {
      onParentAbort = () => {
        const err = toAbortError(parentSignal.reason);
        reject(err);
        controller.abort(err);
      };
      parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
  });

  let guarded: Promise<T>;
  try {
    guarded = Promise.resolve(run(controller.signal));
  } catch (err) {
    guarded = Promise.reject(err);
  }
  guarded.catch(() => {});

  return Promise.race([guarded, stop]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
    if (parentSignal && onParentAbort) {
      parentSignal.removeEventListener('abort', onParentAbort);
    }
  });
}
