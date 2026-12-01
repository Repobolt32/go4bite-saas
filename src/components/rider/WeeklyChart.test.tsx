import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import WeeklyChart from './WeeklyChart';

const bars = [
  { key: 'w1', label: 'W1', total: 0, deliveries: 0 },
  { key: 'w2', label: 'W2', total: 40, deliveries: 1 },
  { key: 'w3', label: 'W3', total: 100, deliveries: 2, highlight: true },
];

describe('WeeklyChart', () => {
  it('renders one bar per entry and exposes the bar count', () => {
    render(<WeeklyChart bars={bars} />);

    const chart = screen.getByTestId('weekly-chart');
    expect(chart).toHaveAttribute('data-bars', '3');
    expect(screen.getByText('W1')).toBeInTheDocument();
    expect(screen.getByText('W2')).toBeInTheDocument();
    expect(screen.getByText('W3')).toBeInTheDocument();
    expect(screen.getByText('W2').closest('g')?.querySelector('rect')).toBeTruthy();
  });

  it('uses the today gradient only for highlighted bars', () => {
    render(<WeeklyChart bars={bars} />);

    const rects = Array.from(screen.getByTestId('weekly-chart').querySelectorAll('rect'));
    expect(rects).toHaveLength(3);
    expect(rects[2].getAttribute('fill')).toBe('url(#barGradientToday)');
    expect(rects[1].getAttribute('fill')).toBe('url(#barGradient)');
  });

  it('shows the amount and order count on hover, then hides it', () => {
    render(<WeeklyChart bars={bars} />);

    const rect = screen.getByText('W2').closest('g')?.querySelector('rect');
    expect(rect).toBeTruthy();
    fireEvent.mouseEnter(rect as Element);

    expect(screen.getByText('₹40 · 1 orders')).toBeInTheDocument();
    fireEvent.mouseLeave(rect as Element);
    expect(screen.queryByText('₹40 · 1 orders')).not.toBeInTheDocument();
  });

  it('renders an empty chart without bars', () => {
    render(<WeeklyChart bars={[]} />);

    const chart = screen.getByTestId('weekly-chart');
    expect(chart).toHaveAttribute('data-bars', '0');
    expect(chart.querySelectorAll('rect')).toHaveLength(0);
  });

  it('uses the light surface and labels when tone="light"', () => {
    render(<WeeklyChart bars={bars} tone="light" />);

    const chart = screen.getByTestId('weekly-chart');
    expect(chart.className).toContain('bg-white');
    expect(chart.querySelector('text')?.getAttribute('class')).toContain('fill-[#696969]');
  });

  it('defaults to the dark tone and Income Trend title', () => {
    render(<WeeklyChart bars={bars} />);

    const chart = screen.getByTestId('weekly-chart');
    expect(chart.className).toContain('bg-[#252525]');
    expect(screen.getByText('Income Trend')).toBeInTheDocument();
  });

  it('renders a custom title', () => {
    render(<WeeklyChart bars={bars} title="This Week" />);

    expect(screen.getByText('This Week')).toBeInTheDocument();
    expect(screen.queryByText('Income Trend')).not.toBeInTheDocument();
  });
});
