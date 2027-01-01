import { describe, it, expect } from 'vitest';
import {
  RELEASE_WINDOW_SECONDS,
  isReleasedToOwner,
  resolveReleaseAnchorMs,
  resolveReleaseAtMs,
} from '@/lib/releaseWindow';

describe('releaseWindow', () => {
  it('uses 30 seconds as the shared release window', () => {
    expect(RELEASE_WINDOW_SECONDS).toBe(30);
  });

  it('anchors online orders on paid_at over created_at', () => {
    const order = {
      payment_method: 'razorpay',
      created_at: '2027-01-01T10:00:00.000Z',
      paid_at: '2027-01-01T10:01:00.000Z',
    };
    expect(resolveReleaseAnchorMs(order)).toBe(Date.parse('2027-01-01T10:01:00.000Z'));
    expect(resolveReleaseAtMs(order)).toBe(Date.parse('2027-01-01T10:01:30.000Z'));
  });

  it('falls back to created_at for online orders without paid_at', () => {
    const order = {
      payment_method: 'razorpay',
      created_at: '2027-01-01T10:00:00.000Z',
      paid_at: null,
    };
    expect(resolveReleaseAnchorMs(order)).toBe(Date.parse('2027-01-01T10:00:00.000Z'));
  });

  it('anchors COD orders on created_at even if paid_at is present', () => {
    const order = {
      payment_method: 'cod',
      created_at: '2027-01-01T10:00:00.000Z',
      paid_at: '2027-01-01T10:05:00.000Z',
    };
    expect(resolveReleaseAnchorMs(order)).toBe(Date.parse('2027-01-01T10:00:00.000Z'));
  });

  it('treats the exact boundary as released', () => {
    const order = {
      payment_method: 'cod',
      created_at: '2027-01-01T10:00:00.000Z',
    };
    const releaseAt = Date.parse('2027-01-01T10:00:30.000Z');
    expect(isReleasedToOwner(order, releaseAt - 1)).toBe(false);
    expect(isReleasedToOwner(order, releaseAt)).toBe(true);
    expect(isReleasedToOwner(order, releaseAt + 1)).toBe(true);
  });

  it('returns null for missing or unparseable timestamps', () => {
    expect(resolveReleaseAnchorMs({})).toBeNull();
    expect(resolveReleaseAnchorMs({ created_at: 'not-a-date' })).toBeNull();
    expect(resolveReleaseAtMs({ payment_method: 'cod', created_at: '' })).toBeNull();
    expect(isReleasedToOwner({ created_at: null }, Date.now())).toBe(false);
  });

  it('honors a custom window', () => {
    const order = { payment_method: 'cod', created_at: '2027-01-01T10:00:00.000Z' };
    expect(isReleasedToOwner(order, Date.parse('2027-01-01T10:00:05.000Z'), 5)).toBe(true);
    expect(resolveReleaseAtMs(order, 15)).toBe(Date.parse('2027-01-01T10:00:15.000Z'));
  });
});
