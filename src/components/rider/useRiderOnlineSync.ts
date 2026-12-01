'use client';

import { useCallback, useRef, useState } from 'react';
import { setRiderOnline } from '@/app/actions/riderActions';
import { logger } from '@/lib/logger';

interface SyncRider {
  token: string;
  id: string;
}

/**
 * F13: optimistic online state with rollback. `setIsOnline` updates UI
 * immediately; if the DB write resolves {success:false} (and is still the
 * latest request), the UI state and the localStorage mirror revert and a
 * sync error is logged for the caller to toast.
 */
export function useRiderOnlineSync(rider: SyncRider | null): {
  isOnline: boolean;
  setIsOnline: (v: boolean) => void;
  hydrateOnline: (v: boolean) => void;
  toggleOnline: () => void;
  lastSyncError: string | null;
} {
  const [isOnline, setIsOnlineState] = useState(false);
  const [lastSyncError, setLastSyncError] = useState<string | null>(null);
  const seqRef = useRef(0);

  const persist = useCallback((next: boolean) => {
    const seq = ++seqRef.current;
    if (!rider) return;
    setRiderOnline(rider.token, rider.id, next).then((res) => {
      if (seq !== seqRef.current) return; // stale response — newer toggle owns the truth
      if (!res.success) {
        // F13: roll the optimistic state back; DB is authoritative.
        setIsOnlineState(!next);
        localStorage.setItem('rider_isOnline', String(!next));
        setLastSyncError(res.error || 'Online status not saved');
        logger.warn('[useRiderOnlineSync] Online sync failed, rolled back:', res.error);
      } else {
        localStorage.setItem('rider_isOnline', String(next));
        setLastSyncError(null);
      }
    }).catch((err) => {
      if (seq !== seqRef.current) return;
      setIsOnlineState(!next);
      localStorage.setItem('rider_isOnline', String(!next));
      setLastSyncError('Online status not saved');
      logger.warn('[useRiderOnlineSync] Online sync threw, rolled back:', err);
    });
  }, [rider]);

  const setIsOnline = useCallback((v: boolean) => {
    setIsOnlineState(v);
    persist(v);
  }, [persist]);

  const toggleOnline = useCallback(() => {
    let next = false;
    setIsOnlineState((prev) => {
      next = !prev;
      return next;
    });
    persist(next);
  }, [persist]);

  // State-only hydration for a server-read value: never writes back to the DB.
  const hydrateOnline = useCallback((v: boolean) => {
    setIsOnlineState(v);
  }, []);

  return { isOnline, setIsOnline, hydrateOnline, toggleOnline, lastSyncError };
}
