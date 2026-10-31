'use client';

import { useEffect, useRef, useState } from 'react';
import { Bike, User } from 'lucide-react';
import { getRiderInfoById } from '@/app/actions/ownerActions';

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
    if (riderId && !riderName) {
      // Fail open: presence stays null (no chip, actions enabled) when the
      // lookup fails — including unit tests where the server action rejects.
      getRiderInfoById(riderId)
        .then((data) => {
          if (data) {
            setRiderName(data.name);
            if (data.phone) setRiderPhone(data.phone);
            const online = data.is_online ?? null;
            setRiderOnline(online);
            presenceRef.current?.(online);
          }
        })
        .catch(() => {});
    }
  }, [riderId, riderName]);

  // Rider assignment is refreshed via parent polling (OwnerDashboardClient 5s poll); no realtime (view never emits).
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
