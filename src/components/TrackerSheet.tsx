'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { motion, useDragControls, type PanInfo } from 'framer-motion';
import { ChevronDown } from 'lucide-react';

// Sheet geometry as fractions of the live viewport. Collapsed shows the peek
// header + current status; expanded leaves the top ~12% for the map + floating
// header. Measured in px for deterministic drag constraints.
const PEEK_RATIO = 0.34;
const EXPAND_RATIO = 0.88;

export default function TrackerSheet({
  children,
  expandOnKey = null,
  requestExpandSignal,
  requestCollapseSignal,
}: {
  children: ReactNode;
  expandOnKey?: string | null;
  requestExpandSignal?: number;
  requestCollapseSignal?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const [viewportH, setViewportH] = useState(0);
  const controls = useDragControls();
  const lastExpandKey = useRef<string | null>(null);
  const lastSignalRef = useRef(requestExpandSignal);
  const lastCollapseSignalRef = useRef(requestCollapseSignal);
  const suppressNextClick = useRef(false);

  useEffect(() => {
    if (requestExpandSignal === undefined) return;
    if (lastSignalRef.current === undefined) {
      lastSignalRef.current = requestExpandSignal;
      return;
    }
    if (requestExpandSignal !== lastSignalRef.current) {
      lastSignalRef.current = requestExpandSignal;
      setExpanded(true);
    }
  }, [requestExpandSignal]);

  useEffect(() => {
    if (requestCollapseSignal === undefined) return;
    if (lastCollapseSignalRef.current === undefined) {
      lastCollapseSignalRef.current = requestCollapseSignal;
      return;
    }
    if (requestCollapseSignal !== lastCollapseSignalRef.current) {
      lastCollapseSignalRef.current = requestCollapseSignal;
      setExpanded(false);
    }
  }, [requestCollapseSignal]);

  const measure = useCallback(() => {
    setViewportH(window.innerHeight);
  }, []);

  useEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure]);

  // Follow status transitions: a new stage deserves to be seen. First render
  // only records the key so the initial status does not force expansion.
  useEffect(() => {
    if (!expandOnKey) return;
    if (lastExpandKey.current === null) {
      lastExpandKey.current = expandOnKey;
      return;
    }
    if (expandOnKey !== lastExpandKey.current) {
      lastExpandKey.current = expandOnKey;
      setExpanded(true);
    }
  }, [expandOnKey]);

  const peekRatio = expandOnKey === 'out_for_delivery' || expandOnKey === 'ready' ? 0.54 : PEEK_RATIO;
  const collapseOffset = viewportH > 0 ? Math.max(0, Math.round(viewportH * (EXPAND_RATIO - peekRatio))) : 0;
  const sheetHeight = viewportH > 0 ? Math.round(viewportH * EXPAND_RATIO) : 0;

  const handleDragEnd = (_e: unknown, info: PanInfo) => {
    suppressNextClick.current = true;
    const travel = collapseOffset || 1;
    if (info.offset.y < -travel * 0.25 || info.velocity.y < -500) setExpanded(true);
    else if (info.offset.y > travel * 0.25 || info.velocity.y > 500) setExpanded(false);
  };

  return (
    <motion.section
      id="order-tracker-sheet"
      data-testid="tracker-sheet"
      aria-expanded={expanded}
      drag="y"
      dragListener={false}
      dragControls={controls}
      dragConstraints={{ top: 0, bottom: collapseOffset }}
      dragElastic={0}
      dragMomentum={false}
      onDragEnd={handleDragEnd}
      animate={{ y: expanded ? 0 : collapseOffset }}
      transition={{ type: 'tween', duration: 0.2, ease: 'easeOut' }}
      className="fixed inset-x-0 bottom-0 z-30 flex flex-col rounded-t-[2rem] border-t border-slate-100 bg-white shadow-[0_-8px_32px_rgba(15,23,42,0.12)]"
      style={{ height: sheetHeight || '88vh' }}
    >
      <button
        type="button"
        data-testid="tracker-sheet-handle"
        aria-controls="order-tracker-sheet"
        aria-expanded={expanded}
        aria-label="Toggle live order tracker panel"
        onPointerDown={(e) => {
          suppressNextClick.current = false;
          controls.start(e);
        }}
        onClick={() => {
          if (suppressNextClick.current) {
            suppressNextClick.current = false;
            return;
          }
          setExpanded((v) => !v);
        }}
        className="flex w-full shrink-0 items-center justify-center gap-3 py-3"
      >
        <span className="h-1.5 w-12 rounded-full bg-slate-200" />
        <ChevronDown size={18} className={`text-slate-400 transition-transform ${expanded ? '' : 'rotate-180'}`} />
      </button>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {children}
      </div>
    </motion.section>
  );
}
