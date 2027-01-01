import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import ReportRangePicker from '@/components/admin/ReportRangePicker';

afterEach(() => {
  cleanup();
});

describe('ReportRangePicker', () => {
  it('seeds inputs from props and applies a valid start <= end range', () => {
    const onRangeSelect = vi.fn();
    render(
      <ReportRangePicker
        start="2026-12-20"
        end="2026-12-26"
        onRangeSelect={onRangeSelect}
      />,
    );
    const start = screen.getByTestId('report-range-start') as HTMLInputElement;
    const end = screen.getByTestId('report-range-end') as HTMLInputElement;
    expect(start.value).toBe('2026-12-20');
    expect(end.value).toBe('2026-12-26');

    fireEvent.change(start, { target: { value: '2026-12-01' } });
    fireEvent.change(end, { target: { value: '2026-12-15' } });
    fireEvent.click(screen.getByText('Apply'));

    expect(onRangeSelect).toHaveBeenCalledWith({ start: '2026-12-01', end: '2026-12-15' });
  });

  it('disables Apply until both dates are set and start <= end', () => {
    const onRangeSelect = vi.fn();
    render(<ReportRangePicker onRangeSelect={onRangeSelect} />);
    const apply = screen.getByText('Apply') as HTMLButtonElement;
    expect(apply.disabled).toBe(true);

    const start = screen.getByTestId('report-range-start');
    const end = screen.getByTestId('report-range-end');
    fireEvent.change(start, { target: { value: '2026-12-15' } });
    expect(apply.disabled).toBe(true);
    fireEvent.change(end, { target: { value: '2026-12-01' } });
    expect(apply.disabled).toBe(true);
    fireEvent.click(apply);
    expect(onRangeSelect).not.toHaveBeenCalled();

    fireEvent.change(start, { target: { value: '2026-12-01' } });
    expect(apply.disabled).toBe(false);
  });

  it('syncs drafts when props change and respects disabled', () => {
    const onRangeSelect = vi.fn();
    const { rerender } = render(
      <ReportRangePicker
        start="2026-12-20"
        end="2026-12-26"
        onRangeSelect={onRangeSelect}
        disabled
      />,
    );
    expect((screen.getByTestId('report-range-start') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByText('Apply') as HTMLButtonElement).disabled).toBe(true);

    rerender(
      <ReportRangePicker
        start="2026-12-01"
        end="2026-12-07"
        onRangeSelect={onRangeSelect}
      />,
    );
    expect((screen.getByTestId('report-range-start') as HTMLInputElement).value).toBe('2026-12-01');
    expect((screen.getByTestId('report-range-end') as HTMLInputElement).value).toBe('2026-12-07');
  });
});
