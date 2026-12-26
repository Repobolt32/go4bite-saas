/**
 * Performance measurement utilities for client-side navigation transitions.
 */

import { rateNavTransition, reportMetric } from '@/lib/metricReporter';

export function markNavClick(destination?: string): void {
  if (typeof window === 'undefined' || !window.performance || !performance.mark) return;
  try {
    performance.clearMarks('nav-click');
    if (destination) {
      const specific = `nav-click:${destination}`;
      performance.clearMarks(specific);
      performance.mark(specific);
    }
    performance.mark('nav-click');
  } catch {
    // Ignore mark errors
  }
}

export function measureNavTransition(destination?: string): number | null {
  if (typeof window === 'undefined' || !window.performance || !performance.measure) return null;
  const specificMark = destination ? `nav-click:${destination}` : null;
  const markName = specificMark && performance.getEntriesByName(specificMark).length > 0
    ? specificMark
    : 'nav-click';

  if (performance.getEntriesByName(markName).length === 0) {
    return null;
  }

  try {
    const measureName = destination ? `nav-transition:${destination}` : 'nav-transition';
    performance.measure(measureName, markName);
    const entries = performance.getEntriesByName(measureName);
    const latest = entries[entries.length - 1];
    const duration = latest ? latest.duration : null;

    if (duration !== null) {
      console.log(`[nav-timing] click -> content ${destination || ''}: ${Math.round(duration)}ms`);
      const route =
        destination ||
        (typeof window !== 'undefined' && window.location ? window.location.pathname : '/');
      reportMetric({
        route,
        metric: 'NAV_TRANSITION',
        value: duration,
        rating: rateNavTransition(duration),
        navigationType: 'navigate',
      });
    }

    performance.clearMarks(markName);
    if (specificMark) performance.clearMarks(specificMark);
    performance.clearMeasures(measureName);

    return duration;
  } catch {
    return null;
  }
}
