'use client';

import { useEffect, useState } from 'react';
import { getOrderPickupCode } from '@/app/actions/ownerActions';

interface PickupCodePanelProps {
  orderId: string;
}

/**
 * Owner-side visual pickup code display.
 * Polls the stable pickup code from order_pickup_codes while the order is
 * in preparing or ready state. Renders nothing when no code is active.
 */
export default function PickupCodePanel({ orderId }: PickupCodePanelProps) {
  const [code, setCode] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const res = await getOrderPickupCode(orderId);
        if (!active || !res.success) return;
        setCode(res.data?.code ?? null);
      } catch {
        /* transient — retry next poll */
      }
    };
    load();
    const poll = setInterval(load, 5000);
    return () => {
      active = false;
      clearInterval(poll);
    };
  }, [orderId]);

  if (!code) return null;

  return (
    <div
      className="mt-4 p-4 bg-blue-50 border border-blue-200 rounded-2xl"
      data-testid="pickup-code-panel"
    >
      <p className="text-xs font-semibold text-blue-700 uppercase tracking-wider mb-1">
        Pickup Code
      </p>
      <p className="text-3xl font-bold tracking-[0.3em] text-blue-900">{code}</p>
      <p className="text-xs text-blue-600 mt-2">
        Show this code to the rider. The rider enters it in the app to confirm pickup.
      </p>
    </div>
  );
}
