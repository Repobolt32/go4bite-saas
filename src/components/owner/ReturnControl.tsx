'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { confirmFoodReturn, forceCloseReturn } from '@/app/actions/ownerActions';
import { DEFAULT_RETURN_FORCE_CLOSE_MINUTES } from '@/lib/returnPolicy';

interface ReturnControlProps {
  orderId: string;
  /** Cap for penalty / food-cost deduction (the order's refundable amount). */
  maxPenalty?: number;
  /** When the pending return row was created — gates the overdue force-close action. */
  returnCreatedAt?: string | null;
  /** Rendered beside the normal-confirm button (the single Return Code field). */
  codeSlot?: ReactNode;
  onDone?: () => void;
  /** Collapses other card accordions when the penalty panel opens. */
  onOpenPenalty?: () => void;
  /** Legacy alias for older callers: when true, allow force-close immediately. */
  canForceClose?: boolean;
  handedBackAt?: string | null;
  /** Configured force-close window from the server (env-driven). */
  forceCloseMinutes?: number;
}

type ReturnAction = (orderId: string) => Promise<{ success: boolean; error?: string }>;

function clampPenalty(raw: string, cap: number): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return cap > 0 ? 1 : 0;
  return Math.min(cap, Math.max(1, Math.round(parsed)));
}

function parseCustomPenalty(raw: string, cap: number): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return null;
  return Math.min(cap, parsed);
}

export default function ReturnControl({
  orderId,
  maxPenalty,
  returnCreatedAt,
  codeSlot,
  onDone,
  onOpenPenalty,
  canForceClose = false,
  handedBackAt,
  forceCloseMinutes = DEFAULT_RETURN_FORCE_CLOSE_MINUTES,
}: ReturnControlProps) {
  const cap =
    typeof maxPenalty === 'number' && Number.isFinite(maxPenalty) && maxPenalty > 0
      ? maxPenalty
      : 0;

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showPenalty, setShowPenalty] = useState(false);
  const [penaltyMode, setPenaltyMode] = useState<'full' | 'custom'>('full');
  const [penaltyReason, setPenaltyReason] = useState('');
  const [customAmount, setCustomAmount] = useState('');

  const [showForceClose, setShowForceClose] = useState(false);
  const [fcReason, setFcReason] = useState('');
  const [evidenceUrl, setEvidenceUrl] = useState('');
  const [deductFoodCost, setDeductFoodCost] = useState(false);

  const [now, setNow] = useState(() => Date.now());

  const createdMs = returnCreatedAt ? new Date(returnCreatedAt).getTime() : NaN;
  const hasCreatedAt = Number.isFinite(createdMs);
  const overdueAtMs = hasCreatedAt ? createdMs + forceCloseMinutes * 60_000 : Infinity;
  const isOverdue = canForceClose || (Number.isFinite(overdueAtMs) && now >= overdueAtMs);

  useEffect(() => {
    if (isOverdue) return;
    if (!Number.isFinite(overdueAtMs)) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [isOverdue, overdueAtMs]);

  const run = async (fn: ReturnAction) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fn(orderId);
      if (!res.success) {
        setError(res.error || 'Action failed');
      } else {
        onDone?.();
      }
    } catch {
      setError('A network error occurred. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const confirmNormal = () => run((id) => confirmFoodReturn(id, {}));

  const openPenalty = () => {
    setError(null);
    setShowForceClose(false);
    const next = !showPenalty;
    if (next) onOpenPenalty?.();
    setShowPenalty(next);
  };

  const parsedCustom = penaltyMode === 'custom' ? parseCustomPenalty(customAmount, cap) : null;
  const selectedPenalty = penaltyMode === 'full' ? cap : (parsedCustom ?? 0);

  const confirmPenalty = () => {
    if (cap <= 0) {
      setError('No penalty possible on this order');
      return;
    }
    if (penaltyMode === 'custom' && parsedCustom === null) {
      setError(`Enter a penalty amount between ₹1 and ₹${cap}`);
      return;
    }
    if (penaltyReason.trim().length < 3) {
      setError('Penalty reason is required');
      return;
    }
    run((id) =>
      confirmFoodReturn(id, {
        withPenalty: true,
        penaltyReason: penaltyReason.trim(),
        penaltyAmount: selectedPenalty,
      }),
    );
  };

  const forceClose = () => {
    if (fcReason.trim().length < 3) {
      setError('Reason is required to force-close');
      return;
    }
    run((id) =>
      forceCloseReturn(id, {
        reason: fcReason.trim(),
        evidenceUrl: evidenceUrl.trim() || undefined,
        deductFoodCost,
      }),
    );
  };

  return (
    <div className="space-y-2.5" data-testid="cancelled-handoff-controls">
      {handedBackAt && (
        <p className="text-xs text-[#6B7280]">Handed back at {handedBackAt}</p>
      )}
      <div className="flex items-stretch gap-2">
        {codeSlot}
        <button
          type="button"
          onClick={confirmNormal}
          disabled={busy}
          className="flex-1 min-h-[46px] px-3 py-2.5 bg-[#1FAE6B] hover:bg-[#178A54] text-white rounded-lg font-semibold text-sm flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50"
        >
          <CheckCircle2 size={16} className="shrink-0" />
          Confirm food returned
        </button>
      </div>

      <button
        type="button"
        onClick={openPenalty}
        disabled={busy}
        aria-expanded={showPenalty}
        className="w-full py-2.5 px-3 bg-[#FFD400] hover:bg-[#F2C800] text-black border border-black/20 rounded-lg font-bold text-sm transition-colors disabled:opacity-50"
      >
        Confirm with penalty
      </button>

      {isOverdue && (
        <button
          type="button"
          onClick={() => {
            setError(null);
            setShowPenalty(false);
            setShowForceClose((prev) => !prev);
          }}
          disabled={busy}
          aria-expanded={showForceClose}
          className="w-full py-2.5 px-3 bg-[#252525] hover:bg-[#363636] text-white rounded-lg font-semibold text-sm transition-colors disabled:opacity-50"
        >
          Food not returned
        </button>
      )}

      {showPenalty && (
        <div
          className="rounded-lg border border-rose-200 bg-rose-50 p-3.5 space-y-2.5"
          data-testid="penalty-panel"
        >
          {cap <= 0 ? (
            <p className="text-xs font-semibold text-rose-700">
              No penalty possible on this order
            </p>
          ) : (
            <>
              <p className="text-[11px] font-bold uppercase tracking-wide text-[#1F2937]">
                SELECT PENALTY AMOUNT{' '}
                <span className="font-medium normal-case text-[#6B7280]">
                  (Order value: ₹{cap})
                </span>
              </p>

              <label className="flex items-center gap-2 text-xs font-semibold text-[#1F2937]">
                <input
                  type="radio"
                  name={`penalty-mode-${orderId}`}
                  checked={penaltyMode === 'full'}
                  onChange={() => setPenaltyMode('full')}
                  className="accent-[#D02745]"
                />
                <span>100% Penalty — ₹{cap}</span>
              </label>

              <label className="flex items-center gap-2 text-xs font-semibold text-[#1F2937]">
                <input
                  type="radio"
                  name={`penalty-mode-${orderId}`}
                  checked={penaltyMode === 'custom'}
                  onChange={() => setPenaltyMode('custom')}
                  className="accent-[#D02745]"
                />
                <span>Custom Penalty amount</span>
              </label>

              {penaltyMode === 'custom' && (
                <div className="flex items-center rounded-lg border border-rose-200 bg-white overflow-hidden focus-within:border-[#D02745]">
                  <span
                    className="px-2.5 self-stretch flex items-center text-xs font-semibold text-[#6B7280] border-r border-rose-200"
                    aria-hidden="true"
                  >
                    ₹
                  </span>
                  <input
                    type="number"
                    aria-label="Custom penalty amount"
                    min={1}
                    max={cap}
                    value={customAmount}
                    onChange={(e) => setCustomAmount(e.target.value)}
                    onBlur={() => {
                      if (customAmount !== '') setCustomAmount(String(clampPenalty(customAmount, cap)));
                    }}
                    placeholder={`₹1 – ₹${cap}`}
                    className="w-full p-2 text-xs bg-white text-[#1F2937] outline-none"
                  />
                </div>
              )}

              <textarea
                placeholder="Penalty reason"
                aria-label="Penalty reason"
                value={penaltyReason}
                onChange={(e) => setPenaltyReason(e.target.value)}
                className="w-full p-2 border border-rose-200 rounded-lg text-xs bg-white text-[#1F2937]"
                rows={2}
              />

              <button
                type="button"
                onClick={confirmPenalty}
                disabled={busy}
                className="w-full py-2.5 bg-[#D9303E] hover:bg-[#B92733] text-white rounded-lg font-semibold text-sm transition-colors disabled:opacity-50"
              >
                {penaltyMode === 'full'
                  ? `Confirm with 100% Penalty (₹${cap})`
                  : parsedCustom !== null
                    ? `Confirm with ₹${selectedPenalty} Penalty`
                    : 'Confirm with Penalty'}
              </button>
              <button
                type="button"
                onClick={() => setShowPenalty(false)}
                className="mx-auto block text-xs font-semibold text-[#6B7280] underline underline-offset-2 hover:text-[#1F2937]"
              >
                Cancel
              </button>
            </>
          )}
        </div>
      )}

      {isOverdue && showForceClose && (
        <div
          className="rounded-xl border border-slate-200 bg-[#F9FAFB] p-3.5 space-y-2.5"
          data-testid="force-close-panel"
        >
          <textarea
            placeholder="Reason for not returned"
            aria-label="Force close reason"
            value={fcReason}
            onChange={(e) => setFcReason(e.target.value)}
            className="w-full p-2 border border-slate-200 rounded-lg text-xs bg-white"
            rows={2}
          />
          <input
            type="url"
            placeholder="Evidence URL"
            aria-label="Evidence URL"
            value={evidenceUrl}
            onChange={(e) => setEvidenceUrl(e.target.value)}
            className="w-full p-2 border border-slate-200 rounded-lg text-xs bg-white"
          />
          <label className="flex items-center gap-2 text-xs font-semibold text-[#1F2937]">
            <input
              type="checkbox"
              checked={deductFoodCost}
              onChange={(e) => setDeductFoodCost(e.target.checked)}
            />
            <span>Also deduct food cost (₹{cap}) from payout</span>
          </label>
          <div className="flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setShowForceClose(false)}
              className="text-xs font-semibold text-[#6B7280] underline underline-offset-2 hover:text-[#1F2937]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={forceClose}
              disabled={busy}
              className="flex-1 py-2.5 bg-[#252525] hover:bg-[#363636] text-white rounded-xl font-semibold text-xs transition-colors disabled:opacity-50"
            >
              Close return
            </button>
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="text-xs font-semibold text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}
