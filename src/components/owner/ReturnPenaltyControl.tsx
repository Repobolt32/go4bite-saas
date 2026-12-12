'use client';

import { useState } from 'react';
import { fileReturnPenalty } from '@/app/actions/ownerActions';

interface ReturnPenaltyControlProps {
  orderId: string;
  maxPenalty: number;
  onDone?: () => void;
}

/**
 * S2-07: file a capped, evidence-backed penalty for a resolved return within
 * the seven-day window. The action refuses a missing reason or evidence, a
 * late claim, a second claim, and an amount above the cap.
 */
export default function ReturnPenaltyControl({
  orderId,
  maxPenalty,
  onDone,
}: ReturnPenaltyControlProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [evidenceUrl, setEvidenceUrl] = useState('');
  const [amount, setAmount] = useState(String(maxPenalty));

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fileReturnPenalty(orderId, {
        amount: Number(amount),
        reason: reason.trim(),
        evidenceUrl: evidenceUrl.trim(),
      });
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

  return (
    <div className="p-4 bg-[#FFF5F5] border border-[#E23744]/30 rounded-2xl space-y-2">
      <p className="text-xs font-semibold text-[#E23744] uppercase tracking-wider">File return penalty</p>
      <p className="text-xs text-[#9C9C9C]">
        Evidence and a reason are required. The penalty is capped at ₹{maxPenalty} and deducted at settlement.
      </p>
      <textarea
        placeholder="Penalty reason"
        aria-label="Penalty reason"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        className="w-full p-2 border border-[#E5E5E5] rounded-lg text-xs"
        rows={2}
      />
      <input
        placeholder="Evidence URL"
        aria-label="Penalty evidence URL"
        value={evidenceUrl}
        onChange={(e) => setEvidenceUrl(e.target.value)}
        className="w-full p-2 border border-[#E5E5E5] rounded-lg text-xs"
      />
      <input
        type="number"
        aria-label={`Penalty amount (max ₹${maxPenalty})`}
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        className="w-full p-2 border border-[#E5E5E5] rounded-lg text-xs"
      />
      <button
        onClick={submit}
        disabled={busy}
        className="w-full py-2 bg-[#E23744] hover:bg-[#c22f3a] text-white rounded-xl font-semibold uppercase tracking-wider text-xs transition-colors disabled:opacity-50"
      >
        File penalty
      </button>
      {error && <p className="text-xs text-[#E23744]">{error}</p>}
    </div>
  );
}
