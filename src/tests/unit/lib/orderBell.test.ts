import { describe, it, expect } from 'vitest';
import {
  BELL_MESSAGES,
  BELL_WINDOW_MINUTES,
  RELEASE_WINDOW_SECONDS,
  REJECTION_REASONS,
  bellSecondsRemaining,
  isRejectionReason,
  resolveBellState,
} from '@/lib/orderBell';

const NOW = Date.parse('2026-12-11T10:00:00.000Z');
const iso = (offsetSeconds: number) => new Date(NOW + offsetSeconds * 1000).toISOString();

const codOrder = (createdAt: string | null, extra: Partial<Parameters<typeof resolveBellState>[0]> = {}) => ({
  payment_method: 'cod',
  payment_status: 'pending',
  paid_at: null,
  created_at: createdAt,
  ...extra,
});

describe('resolveBellState', () => {
  it('anchors COD on created_at', () => {
    const state = resolveBellState(codOrder(iso(-31)), NOW);
    expect(state.phase).toBe('released');
    expect(state.anchorIso).toBe(iso(-31));
    expect(state.releaseAtIso).toBe(iso(-1));
    expect(state.bellEndsAtIso).toBe(iso(RELEASE_WINDOW_SECONDS + BELL_WINDOW_MINUTES * 60 - 31));
  });

  it('refuses inside the 30-second release window', () => {
    expect(resolveBellState(codOrder(iso(-10)), NOW).phase).toBe('pre_release');
    expect(resolveBellState(codOrder(iso(0)), NOW).phase).toBe('pre_release');
  });

  it('releases exactly at 30 seconds and expires at 5:30', () => {
    expect(resolveBellState(codOrder(iso(-RELEASE_WINDOW_SECONDS)), NOW).phase).toBe('released');
    expect(
      resolveBellState(codOrder(iso(-(RELEASE_WINDOW_SECONDS + BELL_WINDOW_MINUTES * 60))), NOW).phase
    ).toBe('expired');
  });

  it('anchors online orders on paid_at, not created_at', () => {
    const state = resolveBellState(
      {
        payment_method: 'online',
        payment_status: 'paid',
        paid_at: iso(-60),
        created_at: iso(-600),
      },
      NOW
    );
    expect(state.phase).toBe('released');
    expect(state.anchorIso).toBe(iso(-60));
  });

  it('falls back to created_at for a legacy paid online order with no paid_at', () => {
    const state = resolveBellState(
      {
        payment_method: 'online',
        payment_status: 'paid',
        paid_at: null,
        created_at: iso(-60),
      },
      NOW
    );
    expect(state.phase).toBe('released');
    expect(state.anchorIso).toBe(iso(-60));
  });

  it('never rings an unpaid online order', () => {
    const state = resolveBellState(
      {
        payment_method: 'online',
        payment_status: 'pending',
        paid_at: null,
        created_at: iso(-600),
      },
      NOW
    );
    expect(state.phase).toBe('invalid');
  });

  it('fails closed on a missing or invalid timestamp', () => {
    expect(resolveBellState(codOrder(null), NOW).phase).toBe('invalid');
    expect(resolveBellState(codOrder('not-a-date'), NOW).phase).toBe('invalid');
  });
});

describe('bellSecondsRemaining', () => {
  it('counts down from the bell end and stops at zero', () => {
    const state = resolveBellState(codOrder(iso(-30)), NOW);
    expect(bellSecondsRemaining(state, NOW)).toBe(BELL_WINDOW_MINUTES * 60);
    expect(bellSecondsRemaining(state, NOW + BELL_WINDOW_MINUTES * 60 * 1000)).toBe(0);
    expect(bellSecondsRemaining(state, NOW + 60 * 60 * 1000)).toBe(0);
  });
});

describe('rejection reasons', () => {
  it('accepts only the documented short list', () => {
    for (const reason of REJECTION_REASONS) expect(isRejectionReason(reason)).toBe(true);
    expect(isRejectionReason('')).toBe(false);
    expect(isRejectionReason('because')).toBe(false);
  });

  it('exposes stable messages', () => {
    expect(BELL_MESSAGES.releaseWindow).toMatch(/release window/i);
    expect(BELL_MESSAGES.afterBell).toMatch(/accept window has closed/i);
    expect(BELL_MESSAGES.reasonRequired).toMatch(/reason/i);
  });
});
