'use client';

import { useState } from 'react';
import { confirmFoodReturn, forceCloseReturn } from '@/app/actions/ownerActions';
import { RETURN_FORCE_CLOSE_MINUTES } from '@/lib/cancellation';

interface ReturnControlProps {
  orderId: string;
  canForceClose?: boolean;
  handedBackAt?: string | null;
  onDone?: () => void;
}

type ReturnAction = (orderId: string) => Promise<{ success: boolean; error?: string }>;

/**
 * S2-07: resolving a pending food return. Confirming records the handback;
 * force-close is the owner's audited exit after the two-hour window. Neither
 * path applies a penalty — a penalty is filed separately, with evidence, from
 * the return-penalty panel.
 */
export default function ReturnControl({
  orderId,
  canForceClose = false,
  handedBackAt,
  onDone,
}: ReturnControlProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fcReason, setFcReason] = useState('');
  const [evidenceUrl, setEvidenceUrl] = useState('');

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

  const confirmNormal = () => run((id) => confirmFoodReturn(id));

  const forceClose = () => {
    if (fcReason.trim().length < 3) {
      setError('Reason is required to force-close');
      return;
    }
    run((id) => forceCloseReturn(id, { reason: fcReason.trim(), evidenceUrl: evidenceUrl.trim() || undefined }));
  };

  return (
    <div className="mt-4 p-4 bg-[#FFF5F5] border border-[#E23744]/30 rounded-2xl">
      <p className="text-xs font-semibold text-[#E23744] uppercase tracking-wider mb-2">Rider returning order</p>
      {handedBackAt && <p className="text-xs text-[#9C9C9C] mb-2">Handed back at {handedBackAt}</p>}
      <p className="text-xs text-[#9C9C9C] mb-3">Confirm once the rider hands the food back.</p>
      <div className="flex gap-3">
        <button
          onClick={confirmNormal}
          disabled={busy}
          className="flex-1 py-3 bg-[#3AB757] hover:bg-[#2b9241] text-white rounded-xl font-semibold uppercase tracking-wider text-xs transition-colors disabled:opacity-50"
        >
          Confirm food returned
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
        </div>
      )}

      {error && <p className="text-xs text-[#E23744] mt-2">{error}</p>}
    </div>
  );
}
