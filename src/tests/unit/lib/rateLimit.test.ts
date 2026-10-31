import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { rateLimit, _store } from '@/lib/rateLimit';

describe('rateLimit TTL eviction (BUG-003)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    _store.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('evicts an expired entry so its slot frees (store stays bounded)', () => {
    rateLimit('ip_a', 5);
    expect(_store.has('ip_a')).toBe(true);

    // Window is 60s; advance past it.
    vi.advanceTimersByTime(61_000);
    rateLimit('ip_b', 5); // any call must lazily sweep expired entries

    expect(_store.has('ip_a')).toBe(false);
    expect(_store.has('ip_b')).toBe(true);
  });

  it('a fresh window starts after expiry (limit re-engages, no carryover)', () => {
    for (let i = 0; i < 5; i++) rateLimit('ip_a', 5);
    expect(rateLimit('ip_a', 5).allowed).toBe(false); // over limit

    vi.advanceTimersByTime(61_000);
    expect(rateLimit('ip_a', 5).allowed).toBe(true);
  });

  it('does not evict unexpired entries mid-window', () => {
    rateLimit('ip_a', 5);
    rateLimit('ip_b', 5);
    vi.advanceTimersByTime(30_000);
    rateLimit('ip_c', 5);

    expect(_store.has('ip_a')).toBe(true);
    expect(_store.has('ip_b')).toBe(true);
    expect(_store.has('ip_c')).toBe(true);
  });

  it('sustained unique keys do not grow the store without bound', () => {
    // 2000 unique keys, window expired between batches → store must not
    // accumulate all of them (leak). Entries expire and are swept.
    for (let i = 0; i < 500; i++) rateLimit(`key_${i}`, 5);
    vi.advanceTimersByTime(61_000);
    for (let i = 0; i < 500; i++) rateLimit(`key_${500 + i}`, 5);

    // Only the second batch (unexpired) should remain.
    expect(_store.size).toBe(500);
    expect(_store.has('key_0')).toBe(false);
    expect(_store.has('key_999')).toBe(true);
  });

  it('HUNT-M02: hard-caps store size even within the same active window under flood of unique keys', () => {
    for (let i = 0; i < 10_500; i++) {
      rateLimit(`flood_${i}`, 5);
    }
    expect(_store.size).toBeLessThanOrEqual(10_000);
    expect(_store.has('flood_0')).toBe(false);
    expect(_store.has('flood_10499')).toBe(true);
  });
});
