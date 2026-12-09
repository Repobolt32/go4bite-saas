import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import React from 'react';

const mocks = vi.hoisted(() => ({
  mockChannel: vi.fn(),
  mockRemoveChannel: vi.fn(),
  mockGetRiderLocationForOrder: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/supabase', () => ({
  supabase: { channel: mocks.mockChannel, removeChannel: mocks.mockRemoveChannel },
}));

vi.mock('@/app/actions/trackActions', () => ({
  getRiderLocationForOrder: mocks.mockGetRiderLocationForOrder,
}));

vi.mock('@/components/LiveRiderMap', () => ({
  default: () => <div data-testid="mock-live-rider-map" />,
}));

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }: React.HTMLProps<HTMLDivElement>) => <div {...props}>{children}</div>,
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import OrderTracker from '@/components/OrderTracker';
import {
  TRACKER_MUTED_TEXT,
  TRACKER_MUTED_TEXT_ON_TINT,
  TRACKER_STEP_STYLES,
  type TrackerStepState,
} from '@/lib/trackerTextStyles';

type Rgb = [number, number, number];

// Tailwind v4 default palette is authored in OKLCH. Convert to sRGB so the
// guard measures the colours the browser actually paints, not class names.
function oklchToRgb([l, c, h]: Rgb): Rgb {
  const rad = (h * Math.PI) / 180;
  const a = c * Math.cos(rad);
  const b = c * Math.sin(rad);
  const l3 = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m3 = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s3 = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3,
    -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3,
    -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3,
  ];
  return linear.map((v) => {
    const clamped = Math.min(1, Math.max(0, v));
    const encoded = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
    return Math.round(encoded * 255);
  }) as Rgb;
}

const OKLCH: Record<string, Rgb> = {
  'slate-50': [0.984, 0.003, 247.858],
  'slate-100': [0.968, 0.007, 247.896],
  'slate-500': [0.554, 0.046, 257.417],
  'slate-600': [0.446, 0.043, 257.281],
  'slate-800': [0.279, 0.041, 260.031],
  'gray-50': [0.985, 0.002, 247.839],
  'red-50': [0.971, 0.013, 17.38],
  'emerald-50': [0.979, 0.021, 166.113],
};

const WHITE: Rgb = [255, 255, 255];
const PRIMARY: Rgb = [0xe1, 0x1d, 0x48]; // --color-primary in globals.css
// The step icon animation paints this literal slate-100 value, not a class.
const SLATE_100: Rgb = [241, 245, 249];

function palette(token: string): Rgb {
  if (token === 'white') return WHITE;
  if (token === 'primary') return PRIMARY;
  const value = OKLCH[token];
  if (!value) throw new Error(`No palette value registered for "${token}"`);
  return oklchToRgb(value);
}

function blend(foreground: Rgb, alpha: number, background: Rgb): Rgb {
  return foreground.map((channel, i) => Math.round(channel * alpha + background[i] * (1 - alpha))) as Rgb;
}

const SLATE_50 = palette('slate-50');
const GRAY_50 = palette('gray-50');
const PRIMARY_5 = blend(PRIMARY, 0.05, WHITE);
const RED_50_HALF = blend(palette('red-50'), 0.5, WHITE);
const EMERALD_50_HALF = blend(palette('emerald-50'), 0.5, WHITE);

function textColorToken(classes: string): Rgb {
  const match = classes.match(/(?:^|\s)(?:placeholder-)?text-(white|primary|slate-\d+|gray-\d+)(?=\s|$)/);
  if (!match) throw new Error(`No text colour token in "${classes}"`);
  return palette(match[1]);
}

function fontWeightToken(classes: string): string {
  const match = classes.match(/font-(black|bold|semibold|medium|normal)(?=\s|$)/);
  if (!match) throw new Error(`No font weight token in "${classes}"`);
  return match[1];
}

function relativeLuminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((value) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const STATES: TrackerStepState[] = ['current', 'completed', 'pending'];

describe('tracker text contrast guard (issue #19)', () => {
  it.each(STATES)('%s step label and description stay >= 4.5:1 on the white sheet', (state) => {
    const style = TRACKER_STEP_STYLES[state];
    expect(contrastRatio(textColorToken(style.label), WHITE)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(textColorToken(style.description), WHITE)).toBeGreaterThanOrEqual(4.5);
  });

  it('pending step icon clears the 3:1 non-text floor on its light fill', () => {
    expect(
      contrastRatio(textColorToken(TRACKER_STEP_STYLES.pending.icon), SLATE_100)
    ).toBeGreaterThanOrEqual(3);
  });

  it('current and completed icons stay white on primary', () => {
    for (const state of ['current', 'completed'] as const) {
      expect(
        contrastRatio(textColorToken(TRACKER_STEP_STYLES[state].icon), PRIMARY)
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('muted tracker copy meets 4.5:1 on white and gray-50 surfaces', () => {
    const foreground = textColorToken(TRACKER_MUTED_TEXT);
    expect(contrastRatio(foreground, WHITE)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(foreground, GRAY_50)).toBeGreaterThanOrEqual(4.5);
  });

  it('muted-on-tint tracker copy meets 4.5:1 on every tinted surface it is used on', () => {
    const foreground = textColorToken(TRACKER_MUTED_TEXT_ON_TINT);
    for (const background of [SLATE_50, PRIMARY_5, RED_50_HALF, EMERALD_50_HALF]) {
      expect(contrastRatio(foreground, background)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps current/completed/pending hierarchy in icon fill and weight, not faint text', () => {
    const { current, completed, pending } = TRACKER_STEP_STYLES;
    expect(textColorToken(pending.icon)).not.toEqual(textColorToken(completed.icon));
    expect(textColorToken(pending.icon)).not.toEqual(textColorToken(current.icon));
    expect(fontWeightToken(pending.label)).toBe('bold');
    expect(fontWeightToken(completed.label)).toBe('black');
    expect(fontWeightToken(current.label)).toBe('black');
    expect(fontWeightToken(pending.description)).toBe('medium');
    expect(fontWeightToken(completed.description)).toBe('bold');
  });
});

describe('OrderTracker step rendering — contrast hierarchy (issue #19)', () => {
  beforeEach(() => {
    mocks.mockChannel.mockReturnValue({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('renders completed/current/pending steps with the guarded icon and weight tokens', () => {
    render(<OrderTracker orderId="order-1" initialStatus="preparing" />);

    const completed = screen.getByTestId('tracker-step-confirmed');
    const current = screen.getByTestId('tracker-step-preparing');
    const pending = screen.getByTestId('tracker-step-ready');

    expect(completed).toHaveAttribute('data-step-status', 'completed');
    expect(current).toHaveAttribute('data-step-status', 'current');
    expect(pending).toHaveAttribute('data-step-status', 'pending');

    const completedLabel = within(completed).getByRole('heading', { name: 'Confirmed' });
    const currentLabel = within(current).getByRole('heading', { name: 'Cooking' });
    const pendingLabel = within(pending).getByRole('heading', { name: 'Ready' });

    expect(completedLabel.className).toContain('text-slate-800');
    expect(completedLabel.className).toContain('font-black');
    expect(currentLabel.className).toContain('text-primary');
    expect(currentLabel.className).toContain('font-black');
    expect(pendingLabel.className).toContain('text-slate-500');
    expect(pendingLabel.className).toContain('font-bold');
    expect(pendingLabel.className).not.toMatch(/text-(slate-200|slate-300|gray-300)/);

    const pendingIcon = pending.firstElementChild as HTMLElement;
    const completedIcon = completed.firstElementChild as HTMLElement;
    expect(pendingIcon.className).toContain('text-slate-500');
    expect(completedIcon.className).toContain('text-white');

    const pendingDescription = within(pending).getByText('Food is ready, waiting for rider pickup');
    const completedDescription = within(completed).getByText('Restaurant received your order');
    expect(pendingDescription.className).toContain('text-slate-500');
    expect(pendingDescription.className).toContain('font-medium');
    expect(completedDescription.className).toContain('text-slate-500');
    expect(completedDescription.className).toContain('font-bold');
    expect(pendingDescription.className).not.toMatch(/text-(slate-200|slate-300)/);
  });
});
