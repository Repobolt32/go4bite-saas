'use client';

import { useEffect, useRef, useState } from 'react';
import { Bike, User } from 'lucide-react';

const RIDER_FETCH_TIMEOUT_MS = 10_000;

interface RiderPanelProps {
  orderId: string;
  orderStatus: string;
  riderId: string | null;
  riderPhone: string | null;
  onPresence?: (isOnline: boolean | null) => void;
}

export default function RiderPanel({ orderStatus, riderId: initialRiderId, riderPhone: initialRiderPhone, onPresence }: RiderPanelProps) {
  const [riderId, setRiderId] = useState<string | null>(initialRiderId);
  const [riderPhone, setRiderPhone] = useState<string | null>(initialRiderPhone);
  const [riderName, setRiderName] = useState<string | null>(null);
  // null = unknown (fail open: no chip, actions enabled)
  const [riderOnline, setRiderOnline] = useState<boolean | null>(null);

  // Ref so the fetch callback never re-subscribes on parent re-renders.
  const presenceRef = useRef(onPresence);
  useEffect(() => {
    presenceRef.current = onPresence;
  });

  useEffect(() => {
    if (!riderId) return;
    let active = true;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), RIDER_FETCH_TIMEOUT_MS);

    // Fail open: presence stays null (no chip, actions enabled) when the
    // lookup fails, returns 404/null, or aborts on timeout.
    fetch(`/api/admin/riders/${encodeURIComponent(riderId)}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) return null;
        const body = (await res.json()) as {
          success?: boolean;
          data?: { name: string; phone: string; is_online: boolean | null } | null;
        };
        if (!body?.success || !body.data) return null;
        return body.data;
      })
      .then((data) => {
        if (!active || controller.signal.aborted || !data) return;
        setRiderName(data.name);
        if (data.phone) setRiderPhone(data.phone);
        const online = data.is_online ?? null;
        setRiderOnline(online);
        presenceRef.current?.(online);
      })
      .catch(() => {})
      .finally(() => {
        clearTimeout(timeoutId);
      });

    return () => {
      active = false;
      clearTimeout(timeoutId);
      controller.abort();
    };
  }, [riderId]);

  // Rider assignment is refreshed via parent polling (OwnerDashboardClient 15s poll); no realtime (view never emits).
  useEffect(() => {
    if (initialRiderId !== riderId) {
      setRiderId(initialRiderId);
      setRiderPhone(initialRiderPhone);
      setRiderName(null);
      setRiderOnline(null);
      presenceRef.current?.(null);
    } else if (initialRiderPhone !== riderPhone && initialRiderPhone) {
      setRiderPhone(initialRiderPhone);
    }
  }, [initialRiderId, initialRiderPhone, riderId, riderPhone]);

  if (!riderId && orderStatus === 'preparing') {
    return (
      <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-amber-50 text-amber-600 border border-amber-100 text-[10px] font-semibold uppercase tracking-wide">
        <Bike size={14} /> Waiting for rider
      </div>
    );
  }

  if (!riderId && orderStatus === 'ready') {
    return (
      <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-red-50 text-red-600 border border-red-100 text-[10px] font-semibold uppercase tracking-wide">
        <Bike size={14} /> No rider — waiting for pickup
      </div>
    );
  }

  if (riderId) {
    if (riderOnline === false) {
      return (
        <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-amber-50 text-amber-700 border border-amber-200 text-[10px] font-semibold uppercase tracking-wide">
          <User size={14} />
          {riderName || 'Rider'} — Offline
        </div>
      );
    }
    return (
      <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-green-50 text-green-600 border border-green-100 text-[10px] font-semibold uppercase tracking-wide">
        <User size={14} />
        {riderName || 'Rider'} — {riderPhone || 'assigned'}
      </div>
    );
  }

  return null;
}
