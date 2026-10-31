const STORAGE_KEY = 'go4bite.checkout.idempotency.v1';

interface StoredAttempt {
  fingerprint: string;
  key: string;
}

function defaultStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function randomKey(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // fall through to a timestamp-based key
  }
  return `idem-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * Returns the idempotency key for one checkout attempt. The key is bound to a
 * cart fingerprint and persisted in sessionStorage, so a retry after a network
 * failure, remount, or reload reuses the same key (server-side dedupe) instead
 * of creating a duplicate order. A different cart/address gets a new key.
 */
export function getCheckoutIdempotencyKey(
  fingerprint: string,
  storage: Storage | null = defaultStorage(),
): string {
  if (storage) {
    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<StoredAttempt> | null;
        if (parsed?.fingerprint === fingerprint && typeof parsed.key === 'string' && parsed.key) {
          return parsed.key;
        }
      }
    } catch {
      // corrupted/unavailable storage falls through to a fresh attempt
    }
  }

  const key = randomKey();
  if (storage) {
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify({ fingerprint, key } satisfies StoredAttempt));
    } catch {
      // best effort: a storage-less retry cannot be deduped client-side
    }
  }
  return key;
}

/** Rotate after a completed order or an abandoned attempt. */
export function clearCheckoutIdempotencyKey(storage: Storage | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(STORAGE_KEY);
  } catch {
    // ignore storage failures
  }
}
