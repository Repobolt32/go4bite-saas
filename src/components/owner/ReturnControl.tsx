'use client';

import { useState } from 'react';
import { confirmFoodReturn, forceCloseReturn } from '@/app/actions/ownerActions';

interface ReturnControlProps {
  orderId: string;
  canForceClose?: boolean;
  onDone?: () => void;
}

type ReturnAction = (orderId: string) => Promise<{ success: boolean; error?: string }>;

/**
 * Part C: owner controls for closing a pending food-return leg. Confirming
 * closes it immediately; force-close is only allowed after the timeout.
 */
export default function ReturnControl({ orderId, canForceClose = false, onDone }: ReturnControlProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  return (
    <div className="mt-4 p-4 bg-[#FFF5F5] border border-[#E23744]/30 rounded-2xl">
      <p className="text-xs font-semibold text-[#E23744] uppercase tracking-wider mb-2">Rider returning order</p>
      <p className="text-xs text-[#9C9C9C] mb-3">Confirm once the rider hands the food back.</p>
      <div className="flex gap-3">
        <button
          onClick={() => run(confirmFoodReturn)}
          disabled={busy}
          className="flex-1 py-3 bg-[#3AB757] hover:bg-[#2b9241] text-white rounded-xl font-semibold uppercase tracking-wider text-xs transition-colors disabled:opacity-50"
        >
          Confirm food returned
        </button>
        {canForceClose && (
          <button
            onClick={() => run(forceCloseReturn)}
            disabled={busy}
            className="flex-1 py-3 bg-[#252525] border border-[#363636] text-white rounded-xl font-semibold uppercase tracking-wider text-xs transition-colors disabled:opacity-50"
          >
            Force close
          </button>
        )}
      </div>
      {error && <p className="text-xs text-[#E23744] mt-2">{error}</p>}
    </div>
  );
}
