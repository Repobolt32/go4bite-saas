'use client';

import { useState } from 'react';
import { confirmFoodReturn, forceCloseReturn } from '@/app/actions/ownerActions';
import { RETURN_FORCE_CLOSE_MINUTES } from '@/lib/cancellation';

interface ReturnControlProps {
  orderId: string;
  canForceClose?: boolean;
  returnLegEarning?: number;
  maxPenalty?: number;
  handedBackAt?: string | null;
  onDone?: () => void;
}

type ReturnAction = (orderId: string) => Promise<{ success: boolean; error?: string }>;

export default function ReturnControl({
  orderId,
  canForceClose = false,
  returnLegEarning,
  maxPenalty,
  handedBackAt,
  onDone,
}: ReturnControlProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showPenalty, setShowPenalty] = useState(false);
  const [penaltyReason, setPenaltyReason] = useState('');
  const [penaltyAmount, setPenaltyAmount] = useState<string>(
    typeof maxPenalty === 'number' && Number.isFinite(maxPenalty) ? String(maxPenalty) : ''
  );

  const [fcReason, setFcReason] = useState('');
  const [evidenceUrl, setEvidenceUrl] = useState('');
  const [deductFoodCost, setDeductFoodCost] = useState(false);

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

  const confirmPenalty = () => {
    if (penaltyReason.trim().length < 3) {
      setError('Penalty reason is required');
      return;
    }
    const raw = Number(penaltyAmount);
    const cap = typeof maxPenalty === 'number' && Number.isFinite(maxPenalty) ? maxPenalty : raw;
    const clamped = Math.max(0, Math.min(Number.isFinite(raw) ? raw : cap, cap));
    run((id) => confirmFoodReturn(id, { withPenalty: true, penaltyReason: penaltyReason.trim(), penaltyAmount: clamped }));
  };

  const handlePenaltyClick = () => {
    if (!showPenalty) {
      setShowPenalty(true);
      if ((penaltyAmount === '' || penaltyAmount === '0') && typeof maxPenalty === 'number' && Number.isFinite(maxPenalty)) {
        setPenaltyAmount(String(maxPenalty));
      }
      return;
    }
    confirmPenalty();
  };

  const forceClose = () => {
    if (fcReason.trim().length < 3) {
      setError('Reason is required to force-close');
      return;
    }
    run((id) => forceCloseReturn(id, { reason: fcReason.trim(), evidenceUrl: evidenceUrl.trim() || undefined, deductFoodCost }));
  };

  const maxPenaltyLabel = typeof maxPenalty === 'number' && Number.isFinite(maxPenalty) ? maxPenalty : 0;
  const showReturnLegLine = typeof returnLegEarning === 'number' && Number.isFinite(returnLegEarning) && returnLegEarning > 0;

  return (
    <div className="mt-4 p-4 bg-[#FFF5F5] border border-[#E23744]/30 rounded-2xl">
      <p className="text-xs font-semibold text-[#E23744] uppercase tracking-wider mb-2">Rider returning order</p>
      {handedBackAt && <p className="text-xs text-[#9C9C9C] mb-2">Handed back at {handedBackAt}</p>}
      {showReturnLegLine && (
        <p className="text-xs text-[#9C9C9C] mb-2">Return leg ₹{returnLegEarning} is forfeited on a penalized or force-closed return.</p>
      )}
      <p className="text-xs text-[#9C9C9C] mb-3">Confirm once the rider hands the food back.</p>
      <div className="flex gap-3">
        <button
          onClick={confirmNormal}
          disabled={busy}
          className="flex-1 py-3 bg-[#3AB757] hover:bg-[#2b9241] text-white rounded-xl font-semibold uppercase tracking-wider text-xs transition-colors disabled:opacity-50"
        >
          Confirm food returned
        </button>
        <button
          onClick={handlePenaltyClick}
          disabled={busy}
          className="flex-1 py-3 bg-[#E23744] hover:bg-[#c22f3a] text-white rounded-xl font-semibold uppercase tracking-wider text-xs transition-colors disabled:opacity-50"
        >
          Confirm with penalty
        </button>
        {canForceClose ? (
          <button
            onClick={forceClose}
            disabled={busy}
            className="flex-1 py-3 bg-[#252525] border border-[#363636] text-white rounded-xl font-semibold uppercase tracking-wider text-xs transition-colors disabled:opacity-50"
          >
            Force close
          </button>
        ) : (
          <button
            disabled
            title={`Available after ${RETURN_FORCE_CLOSE_MINUTES} minutes`}
            className="flex-1 py-3 bg-[#252525] border border-[#363636] text-white rounded-xl font-semibold uppercase tracking-wider text-xs transition-colors disabled:opacity-50"
          >
            Force close
          </button>
        )}
      </div>

      {showPenalty && (
        <div className="mt-3 space-y-2">
          <label className="block text-xs font-semibold text-[#252525]">Deducted from rider payout (max ₹{maxPenaltyLabel})</label>
          <textarea
            placeholder="Penalty reason"
            aria-label="Penalty reason"
            value={penaltyReason}
            onChange={(e) => setPenaltyReason(e.target.value)}
            className="w-full p-2 border border-[#E5E5E5] rounded-lg text-xs"
            rows={2}
          />
          <input
            type="number"
            aria-label={`Deducted from rider payout (max ₹${maxPenaltyLabel})`}
            value={penaltyAmount}
            onChange={(e) => setPenaltyAmount(e.target.value)}
            className="w-full p-2 border border-[#E5E5E5] rounded-lg text-xs"
          />
          <button
            onClick={confirmPenalty}
            disabled={busy}
            className="w-full py-2 bg-[#E23744] hover:bg-[#c22f3a] text-white rounded-xl font-semibold uppercase tracking-wider text-xs transition-colors disabled:opacity-50"
          >
            Confirm with penalty
          </button>
        </div>
      )}

      {canForceClose && (
        <div className="mt-3 space-y-2">
          <textarea
            placeholder="Reason for force close"
            aria-label="Force close reason"
            value={fcReason}
            onChange={(e) => setFcReason(e.target.value)}
            className="w-full p-2 border border-[#E5E5E5] rounded-lg text-xs"
            rows={2}
          />
          <input
            placeholder="Evidence URL"
            aria-label="Evidence URL"
            value={evidenceUrl}
            onChange={(e) => setEvidenceUrl(e.target.value)}
            className="w-full p-2 border border-[#E5E5E5] rounded-lg text-xs"
          />
          <label className="flex items-center gap-2 text-xs font-semibold text-[#252525]">
            <input
              type="checkbox"
              checked={deductFoodCost}
              onChange={(e) => setDeductFoodCost(e.target.checked)}
            />
            Also deduct food cost (₹{maxPenaltyLabel}) from payout
          </label>
        </div>
      )}

      {error && <p className="text-xs text-[#E23744] mt-2">{error}</p>}
    </div>
  );
}
