'use client';

import { useEffect, useState } from 'react';

export default function RapidoRoadScene() {
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReducedMotion(mq.matches);
    sync();
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, []);

  return (
    <div
      aria-hidden="true"
      data-testid="rapido-road-scene"
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
      className="pointer-events-none relative h-full w-full overflow-hidden select-none bg-gradient-to-b from-[#F8FAFC] via-[#F1F5F9] to-[#E2E8F0]"
    >
      {/* Soft pale-grey city/horizon silhouettes */}
      <svg
        viewBox="0 0 400 200"
        preserveAspectRatio="xMidYMid slice"
        className="absolute inset-x-0 top-[14%] h-40 w-full opacity-80"
      >
        <path
          d="M0 160 L0 120 L28 120 L28 96 L56 96 L56 130 L84 130 L84 82 L120 82 L120 122 L152 122 L152 104 L188 104 L188 134 L228 134 L228 88 L264 88 L264 118 L302 118 L302 98 L338 98 L338 126 L372 126 L372 108 L400 108 L400 160 Z"
          fill="#E2E8F0"
        />
        <circle cx="328" cy="48" r="18" fill="#FFFFFF" opacity="0.85" />
        <ellipse cx="96" cy="52" rx="28" ry="10" fill="#FFFFFF" opacity="0.8" />
        <ellipse cx="116" cy="50" rx="18" ry="8" fill="#FFFFFF" opacity="0.8" />
      </svg>

      {/* Road strip + dashed lane markings + scooter */}
      <div className="absolute inset-x-0 top-[30%] sm:top-[28%] h-24 flex flex-col justify-end">
        {/* Flat scooter rider */}
        <div
          className={`relative z-10 mx-auto mb-[-10px] w-36 sm:w-40 ${
            reducedMotion ? '' : 'rapido-scooter-bob motion-reduce:animate-none'
          }`}
          style={reducedMotion ? { animation: 'none' } : undefined}
        >
          <svg viewBox="0 0 180 110" className="w-full h-auto drop-shadow-sm">
            {/* Ground shadow */}
            <ellipse cx="90" cy="100" rx="52" ry="5" fill="#CBD5E1" />

            {/* Rear & front tires */}
            <circle cx="48" cy="84" r="15" fill="#1E293B" />
            <circle cx="48" cy="84" r="7" fill="#F8FAFC" />
            <circle cx="136" cy="84" r="15" fill="#1E293B" />
            <circle cx="136" cy="84" r="7" fill="#F8FAFC" />

            {/* Rear delivery box */}
            <rect x="26" y="42" width="32" height="24" rx="5" fill="#E23744" />
            <rect x="30" y="46" width="24" height="4" rx="2" fill="#FFFFFF" opacity="0.85" />

            {/* Scooter chassis */}
            <path
              d="M36 74 Q42 58 64 62 L102 64 Q118 64 126 42 L134 42 L144 74 Q138 78 124 78 L54 78 Q40 78 36 74 Z"
              fill="#E23744"
            />
            {/* Seat */}
            <rect x="58" y="54" width="32" height="8" rx="4" fill="#1E293B" />
            {/* Front stem + headlight */}
            <path d="M122 36 L132 70" stroke="#475569" strokeWidth="5" strokeLinecap="round" />
            <rect x="118" y="32" width="12" height="6" rx="3" fill="#1E293B" />
            <circle cx="136" cy="48" r="5" fill="#FFFFFF" />

            {/* Rider torso, legs & helmet */}
            <path
              d="M78 56 L92 66 L96 80"
              stroke="#334155"
              strokeWidth="8"
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
            />
            <path
              d="M74 34 Q82 32 86 42 L84 56 L70 56 Z"
              fill="#FFFFFF"
              stroke="#CBD5E1"
              strokeWidth="1.5"
            />
            <path
              d="M82 40 L108 42 L120 36"
              stroke="#E23744"
              strokeWidth="6"
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
            />
            {/* Helmet */}
            <circle cx="80" cy="22" r="11" fill="#E23744" />
            <path d="M82 18 L91 19 Q92 25 84 26 Z" fill="#FFFFFF" />
          </svg>
        </div>

        {/* Road surface */}
        <div className="relative h-11 w-full bg-[#CBD5E1]/75 border-y border-slate-300/80 overflow-hidden flex items-center">
          <div
            className={`h-1 w-[200%] flex items-center gap-6 ${
              reducedMotion ? '' : 'rapido-road-dash motion-reduce:animate-none'
            }`}
            style={
              reducedMotion
                ? {
                    animation: 'none',
                    backgroundImage:
                      'repeating-linear-gradient(to right, #FFFFFF 0 24px, transparent 24px 48px)',
                  }
                : {
                    backgroundImage:
                      'repeating-linear-gradient(to right, #FFFFFF 0 24px, transparent 24px 48px)',
                  }
            }
          />
        </div>
      </div>
    </div>
  );
}
