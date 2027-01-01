'use client';

import { useEffect, useState } from 'react';
import { Calendar } from 'lucide-react';

interface ReportRangePickerProps {
  start?: string;
  end?: string;
  onRangeSelect: (range: { start: string; end: string }) => void;
  disabled?: boolean;
}

/**
 * Minimal IST-calendar range picker (start/end date inputs) used by the
 * All Orders log. Dates are plain YYYY-MM-DD strings interpreted in IST by
 * the server reader (`resolveReportRange`).
 */
export default function ReportRangePicker({
  start,
  end,
  onRangeSelect,
  disabled = false,
}: ReportRangePickerProps) {
  const [draftStart, setDraftStart] = useState(start ?? '');
  const [draftEnd, setDraftEnd] = useState(end ?? '');

  useEffect(() => {
    setDraftStart(start ?? '');
    setDraftEnd(end ?? '');
  }, [start, end]);

  const canApply = Boolean(draftStart && draftEnd && draftStart <= draftEnd);

  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="report-range-picker">
      <Calendar size={15} className="text-slate-400 shrink-0" aria-hidden="true" />
      <input
        type="date"
        aria-label="Start date"
        data-testid="report-range-start"
        value={draftStart}
        disabled={disabled}
        onChange={(e) => setDraftStart(e.target.value)}
        className="px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 disabled:opacity-60"
      />
      <span className="text-xs text-slate-400">to</span>
      <input
        type="date"
        aria-label="End date"
        data-testid="report-range-end"
        value={draftEnd}
        disabled={disabled}
        onChange={(e) => setDraftEnd(e.target.value)}
        className="px-2 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 disabled:opacity-60"
      />
      <button
        type="button"
        disabled={disabled || !canApply}
        onClick={() => {
          if (!canApply) return;
          const [s, e] = draftStart <= draftEnd ? [draftStart, draftEnd] : [draftEnd, draftStart];
          onRangeSelect({ start: s, end: e });
        }}
        className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
      >
        Apply
      </button>
    </div>
  );
}
