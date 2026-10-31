'use client';

import { useState } from 'react';
import { Star } from 'lucide-react';
import { useToast } from '@/components/ui/ToastProvider';
import { updateAppSettings } from '@/app/actions/settingsActions';
import type { DishRatingBreakdownRow } from '@/types/ratings';

interface DishRatingsPanelProps {
  rows: DishRatingBreakdownRow[];
  threshold: number;
}

export default function DishRatingsPanel({ rows, threshold }: DishRatingsPanelProps) {
  const { push } = useToast();
  const [value, setValue] = useState(String(threshold));
  const [saving, setSaving] = useState(false);

  const saveThreshold = async () => {
    setSaving(true);
    const res = await updateAppSettings({ rating_display_threshold: Number(value) });
    setSaving(false);
    if (res.success) push('Threshold saved.', 'success');
    else push(res.error ?? 'Failed to save threshold', 'error');
  };

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-gray-100 bg-white p-6">
        <h2 className="text-sm font-black uppercase tracking-widest text-gray-500">Display Threshold</h2>
        <p className="mt-1 text-xs text-gray-500">Minimum ratings before a dish average is shown to customers.</p>
        <div className="mt-3 flex items-center gap-2">
          <input
            aria-label="Rating display threshold"
            type="number"
            min={1}
            max={50}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="w-24 rounded-xl border border-gray-200 px-3 py-2 text-sm"
          />
          <button
            type="button"
            onClick={saveThreshold}
            disabled={saving}
            className="rounded-xl bg-blue-500 px-5 py-2 text-[10px] font-black uppercase tracking-widest text-white hover:bg-blue-600 disabled:opacity-50"
          >
            Save
          </button>
        </div>
      </div>

      <div className="rounded-2xl border border-gray-100 bg-white p-6">
        <h2 className="text-sm font-black uppercase tracking-widest text-gray-500">Dish Ratings</h2>
        {rows.length === 0 ? (
          <p className="mt-4 text-sm text-gray-400">No ratings yet.</p>
        ) : (
          <ul className="mt-4 divide-y divide-gray-50">
            {rows.map((row) => (
              <li key={row.menuItemId} className="py-4">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-gray-900">{row.menuItemName ?? 'Deleted dish'}</span>
                  <span className="inline-flex items-center gap-1 text-sm font-bold text-amber-600">
                    <Star size={14} className="fill-amber-500 text-amber-500" />
                    {row.average.toFixed(1)} ({row.count})
                  </span>
                </div>
                {row.recent.length > 0 && (
                  <ul className="mt-2 space-y-1">
                    {row.recent.map((r, i) => (
                      <li key={i} className="text-xs text-gray-500">
                        {r.rating}★ {r.comment ? `“${r.comment}”` : <em>no comment</em>}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
