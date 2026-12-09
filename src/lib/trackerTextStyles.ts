export type TrackerStepState = 'current' | 'completed' | 'pending';

/**
 * Secondary copy on white/light tracker surfaces. 4.76:1 against white, so it
 * clears the WCAG AA floor for normal text where a faint slate-200/300/400 used
 * to sit. Guarded by src/tests/unit/components/trackerContrast.test.tsx.
 */
export const TRACKER_MUTED_TEXT = 'text-slate-500';

/**
 * Secondary copy on tinted tracker panels (primary/5, slate-50, red-50/50,
 * emerald-50/50), where slate-500 alone loses the 4.5:1 margin.
 */
export const TRACKER_MUTED_TEXT_ON_TINT = 'text-slate-600';

/**
 * Step styling for the customer tracker. Neutral copy stays >= 4.5:1 on the
 * white sheet; the current/completed/pending hierarchy is carried by icon fill
 * and label/description weight instead of faint text.
 */
export const TRACKER_STEP_STYLES: Record<
  TrackerStepState,
  { icon: string; label: string; description: string }
> = {
  current: {
    icon: 'text-white',
    label: 'text-primary font-black',
    description: `${TRACKER_MUTED_TEXT} font-bold`,
  },
  completed: {
    icon: 'text-white',
    label: 'text-slate-800 font-black',
    description: `${TRACKER_MUTED_TEXT} font-bold`,
  },
  pending: {
    icon: TRACKER_MUTED_TEXT,
    label: `${TRACKER_MUTED_TEXT} font-bold`,
    description: `${TRACKER_MUTED_TEXT} font-medium`,
  },
};
