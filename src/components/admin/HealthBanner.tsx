'use client';

import { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';

interface HealthCheck {
  degraded: boolean;
  reason?: string;
}

interface HealthResponse {
  status: 'ok' | 'degraded';
  checks: {
    cron: HealthCheck;
    ipBuckets: HealthCheck;
  };
}

const POLL_MS = 5 * 60 * 1000;

export default function HealthBanner() {
  const [degraded, setDegraded] = useState<string[] | null>(null);

  useEffect(() => {
    let cancelled = false;

    const check = async () => {
      if (typeof fetch !== 'function') return;
      try {
        const res = await fetch('/api/health', { cache: 'no-store' });
        const body = (await res.json()) as HealthResponse;
        if (cancelled) return;
        if (body.status === 'ok') {
          setDegraded([]);
          return;
        }
        const reasons = [body.checks?.cron, body.checks?.ipBuckets]
          .filter((c): c is HealthCheck => Boolean(c?.degraded))
          .map((c) => c.reason ?? 'Unknown configuration problem');
        setDegraded(reasons.length ? reasons : ['Deployment health check is degraded.']);
      } catch {
        if (!cancelled) {
          setDegraded(['Cannot reach /api/health — deployment health is unknown.']);
        }
      }
    };

    void check();
    const timer = setInterval(check, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  if (!degraded || degraded.length === 0) return null;

  return (
    <div
      role="alert"
      data-testid="health-banner"
      className="flex items-start gap-3 border-b border-red-200 bg-red-50 px-4 py-3 text-red-800 md:px-10"
    >
      <AlertTriangle size={18} className="mt-0.5 shrink-0" />
      <div className="min-w-0">
        <p className="text-sm font-bold">Deployment needs attention</p>
        <ul className="mt-1 space-y-0.5 text-xs">
          {degraded.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      </div>
    </div>
  );
}
