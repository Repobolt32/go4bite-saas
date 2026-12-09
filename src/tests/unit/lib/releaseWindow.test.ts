import { describe, expect, it } from 'vitest';
import {
  isReleasedToOwner,
  resolveReleaseAnchorMs,
  resolveReleaseAtMs,
} from '@/lib/releaseWindow';

const T0 = Date.parse('2026-12-09T10:00:00.000Z');

describe('resolveReleaseAnchorMs', () => {
  it('anchors an online order on paid_at', () => {
    expect(
      resolveReleaseAnchorMs({
        payment_method: 'online',
        paid_at: '2026-12-09T10:00:05.000Z',
        created_at: '2026-12-09T09:59:00.000Z',
      }),
    ).toBe(T0 + 5000);
  });

  it('anchors COD on created_at even when paid_at is present', () => {
    expect(
      resolveReleaseAnchorMs({
        payment_method: 'cod',
        paid_at: '2026-12-09T10:00:05.000Z',
        created_at: '2026-12-09T09:59:00.000Z',
      }),
    ).toBe(T0 - 60000);
  });

  it('falls back to created_at for legacy online rows without paid_at', () => {
    expect(
      resolveReleaseAnchorMs({
        payment_method: 'online',
        paid_at: null,
        created_at: '2026-12-09T09:59:00.000Z',
      }),
    ).toBe(T0 - 60000);
  });

  it('returns null when no timestamp is usable', () => {
    expect(resolveReleaseAnchorMs({ payment_method: 'online', paid_at: null, created_at: null })).toBeNull();
  });
});

describe('resolveReleaseAtMs', () => {
  it('adds the window to the anchor', () => {
    expect(
      resolveReleaseAtMs({ payment_method: 'online', paid_at: '2026-12-09T10:00:00.000Z' }, 30),
    ).toBe(T0 + 30000);
  });

  it('never returns a negative window', () => {
    expect(
      resolveReleaseAtMs({ payment_method: 'online', paid_at: '2026-12-09T10:00:00.000Z' }, -5),
    ).toBe(T0);
  });
});

describe('isReleasedToOwner', () => {
  const order = { payment_method: 'online', paid_at: '2026-12-09T10:00:00.000Z' };

  it('is not released at 29.9 seconds', () => {
    expect(isReleasedToOwner(order, 30, T0 + 29900)).toBe(false);
  });

  it('is released exactly at the 30-second boundary', () => {
    expect(isReleasedToOwner(order, 30, T0 + 30000)).toBe(true);
  });

  it('is released after the boundary', () => {
    expect(isReleasedToOwner(order, 30, T0 + 31000)).toBe(true);
  });

  it('is not released when the anchor is unknown', () => {
    expect(isReleasedToOwner({ payment_method: 'online', paid_at: null }, 30, T0)).toBe(false);
  });
});
