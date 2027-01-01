'use client';

import { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Bell, Check, X } from 'lucide-react';
import { acceptOrder, acceptSecondOrderOffer, getOffersForRider, rejectOffer } from '@/app/actions/riderActions';
import type { SecondOrderOffer } from '@/lib/automaticBatch';
import { DEFAULT_RIDER_PAYOUT, resolveOrderDisplayEarning, type RiderPayoutConfig } from '@/lib/riderPayout';
import { logger } from '@/lib/logger';
import { useToast } from '@/components/ui/ToastProvider';
import { RIDER_OFFER_REFRESH_EVENT } from '@/hooks/usePushRegistration';

interface BroadcastOrder {
  id: string;
  order_status: string | null;
  rider_id: string | null;
  distance_km: number | null;
  rider_earning: number | null;
  created_at?: string | null;
  customer_name?: string;
  delivery_address?: string;
  [key: string]: unknown;
}

export default function OrderBroadcast({
  riderId,
  sessionToken,
  hasActiveOrder,
  isOnline,
  onAccept,
  payoutConfig = DEFAULT_RIDER_PAYOUT,
}: {
  riderId?: string;
  sessionToken?: string;
  hasActiveOrder: boolean;
  isOnline: boolean;
  onAccept?: () => void;
  payoutConfig?: RiderPayoutConfig;
}) {
  const [broadcastOrder, setBroadcastOrder] = useState<BroadcastOrder | null>(null);
  const [secondOrderOffer, setSecondOrderOffer] = useState<SecondOrderOffer | null>(null);
  const [secondOrderPending, setSecondOrderPending] = useState<'accept' | 'decline' | null>(null);
  const broadcastOrderRef = useRef<BroadcastOrder | null>(null);
  const secondOrderActionInFlightRef = useRef(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const { push } = useToast();

  // Keep ref in sync
  useEffect(() => {
    broadcastOrderRef.current = broadcastOrder;
  }, [broadcastOrder]);

  // Fetch existing offers on mount, online state change, or active order change
  // Server decides eligibility; component keeps isOnline/hasActiveOrder only as an audio gate (don't ring while offline)
  useEffect(() => {
    if (!riderId || hasActiveOrder || !isOnline) {
      broadcastOrderRef.current = null;
      setBroadcastOrder(null);
      setSecondOrderOffer(null);
      audioRef.current?.pause();
      return;
    }

    let cancelled = false;

    const fetchExisting = async () => {
      try {
        const result = await getOffersForRider(sessionToken || '');
        if (cancelled) return;
        if (!result.success) return;
        setSecondOrderOffer(result.secondOrderOffer ?? null);
        if (!result.data || result.data.length === 0) return;
        if (broadcastOrderRef.current) return;

        const first = result.data[0] as unknown as BroadcastOrder;
        broadcastOrderRef.current = first;
        setBroadcastOrder(first);
        audioRef.current?.play().catch((e) => console.warn('Audio play failed:', e));
      } catch (err) {
        logger.error('[OrderBroadcast] Failed to fetch offers:', err);
      }
    };

    fetchExisting();

    return () => { cancelled = true; };
  }, [riderId, hasActiveOrder, isOnline, sessionToken]);

  // 30-second interval check to continuously poll for offers, plus visibility and foreground-push catch-up
  useEffect(() => {
    if (!riderId || hasActiveOrder || !isOnline) return;

    let cancelled = false;

    const refreshOffers = async (clearWhenEmpty: boolean, source: string) => {
      if (document.hidden) return; // F25: hidden page must not reach paid trip routes
      if (!clearWhenEmpty && broadcastOrderRef.current) return;
      try {
        const result = await getOffersForRider(sessionToken || '');
        if (cancelled) return;
        if (result.success) {
          setSecondOrderOffer(result.secondOrderOffer ?? null);
        }
        if (!result.success || !result.data || result.data.length === 0) {
          if (clearWhenEmpty) {
            // No more offers left in the system for this rider
            broadcastOrderRef.current = null;
            setBroadcastOrder(null);
            audioRef.current?.pause();
          }
          return;
        }

        // If not currently showing a broadcast order, show the first offer
        if (!broadcastOrderRef.current) {
          const first = result.data[0] as unknown as BroadcastOrder;
          broadcastOrderRef.current = first;
          setBroadcastOrder(first);
          audioRef.current?.play().catch((e) => console.warn('Audio play failed:', e));
        }
      } catch (err) {
        logger.error(`[OrderBroadcast] Failed to fetch offers ${source}:`, err);
      }
    };

    const intervalId = setInterval(() => void refreshOffers(true, 'in interval'), 30000);
    // F25: catch up immediately when the page becomes visible again.
    const onVisible = () => void refreshOffers(false, 'on visible');
    const onOfferRefresh = () => void refreshOffers(false, 'on push');

    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener(RIDER_OFFER_REFRESH_EVENT, onOfferRefresh);

    return () => {
      cancelled = true;
      clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener(RIDER_OFFER_REFRESH_EVENT, onOfferRefresh);
    };
  }, [riderId, hasActiveOrder, isOnline, sessionToken]);

  // Loop vibration when order broadcast is active
  useEffect(() => {
    if (!broadcastOrder || !isOnline || hasActiveOrder) return;

    const vibrate = () => {
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        navigator.vibrate([500, 200, 500, 200]);
      }
    };

    // Vibrate immediately
    vibrate();

    // Vibrate every 1.5 seconds while ringing
    const vibrateInterval = setInterval(vibrate, 1500);

    return () => {
      clearInterval(vibrateInterval);
      if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
        navigator.vibrate(0);
      }
    };
  }, [broadcastOrder, isOnline, hasActiveOrder]);

  useEffect(() => {
    if (!riderId || hasActiveOrder || !isOnline) return;

    const soundUrl = typeof window !== 'undefined'
      ? `${window.location.origin}/audio/new-order.mp3`
      : '/audio/new-order.mp3';
    const alertSound = new Audio(soundUrl);
    alertSound.loop = true;
    audioRef.current = alertSound;

    const unlockAudio = () => {
      alertSound.play()
        .then(() => {
          alertSound.pause();
          alertSound.currentTime = 0;
        })
        .catch((e) => console.warn('Audio unlock failed:', e));
      document.removeEventListener('touchstart', unlockAudio);
      document.removeEventListener('click', unlockAudio);
    };
    document.addEventListener('touchstart', unlockAudio, { once: true });
    document.addEventListener('click', unlockAudio, { once: true });

    return () => {
      alertSound.pause();
      document.removeEventListener('touchstart', unlockAudio);
      document.removeEventListener('click', unlockAudio);
    };
  }, [riderId, hasActiveOrder, isOnline]);

  // Don't show broadcast if rider is offline or holding the max active orders
  if (!isOnline || hasActiveOrder) return null;
  if (!broadcastOrder && !secondOrderOffer) return null;

  const handleAccept = async () => {
    if (!broadcastOrder || !riderId || !sessionToken) return;
    const result = await acceptOrder(sessionToken, broadcastOrder.id, riderId);
    if (result.success) {
      broadcastOrderRef.current = null;
      setBroadcastOrder(null);
      audioRef.current?.pause();
      onAccept?.();
    } else {
      push(result.error || 'Failed to accept order', 'error');
      // Keep the card visible so rider sees error and can retry; do not clear/pause
    }
  };

  const handleReject = async () => {
    if (!broadcastOrder) return;
    const result = await rejectOffer(sessionToken || '', broadcastOrder.id);
    if (result.success) {
      broadcastOrderRef.current = null;
      setBroadcastOrder(null);
      audioRef.current?.pause();
    } else {
      push('Could not dismiss offer: ' + (result.error || 'Unknown error'), 'error');
      // Keep card visible on failure
    }
  };


  const refreshSecondOrderOffer = async () => {
    try {
      const refreshed = await getOffersForRider(sessionToken || '');
      if (refreshed.success) {
        setSecondOrderOffer(refreshed.secondOrderOffer ?? null);
      }
    } catch (err) {
      logger.error('[OrderBroadcast] Failed to refresh second-order offer:', err);
    }
  };

  const handleSecondOrderAccept = async () => {
    if (!secondOrderOffer || !riderId || !sessionToken || secondOrderActionInFlightRef.current) return;
    secondOrderActionInFlightRef.current = true;
    setSecondOrderPending('accept');
    try {
      const result = await acceptSecondOrderOffer(sessionToken, riderId, secondOrderOffer);
      if (result.success) {
        setSecondOrderOffer(null);
        onAccept?.();
      } else {
        push(result.error || 'Could not accept second-order offer', 'error');
        if (result.refresh) {
          await refreshSecondOrderOffer();
        }
      }
    } finally {
      secondOrderActionInFlightRef.current = false;
      setSecondOrderPending(null);
    }
  };

  const handleSecondOrderDecline = async () => {
    if (!secondOrderOffer || secondOrderActionInFlightRef.current) return;
    secondOrderActionInFlightRef.current = true;
    setSecondOrderPending('decline');
    try {
      const result = await rejectOffer(sessionToken || '', secondOrderOffer.candidateOrderId);
      if (result.success) {
        setSecondOrderOffer(null);
      } else {
        push('Could not dismiss offer: ' + (result.error || 'Unknown error'), 'error');
      }
    } finally {
      secondOrderActionInFlightRef.current = false;
      setSecondOrderPending(null);
    }
  };

  const secondOrderBusy = secondOrderPending !== null;

  return (
    <>
      {secondOrderOffer && !broadcastOrder && (
        <div
          data-testid="second-order-offer"
          data-order-id={secondOrderOffer.candidateOrderId}
          className="mx-4 mb-4 rounded-2xl border border-[#363636] bg-[#252525] p-4 text-white shadow-lg"
        >
          <p className="text-xs font-semibold uppercase tracking-wider text-[#E23744] mb-2">
            Second order offer
          </p>
          <p className="text-sm font-semibold mb-1">
            Combined trip payout: ₹{secondOrderOffer.combinedPayout}
          </p>
          <p className="text-xs text-[#9C9C9C] mb-3">
            Additional earnings: ₹{secondOrderOffer.additionalEarning} vs current assignment ₹{secondOrderOffer.currentEarning}
          </p>
          <div className="flex gap-3">
            <button
              data-testid="second-order-accept-btn"
              onClick={handleSecondOrderAccept}
              disabled={secondOrderBusy}
              aria-busy={secondOrderPending === 'accept'}
              className="flex-1 py-3 bg-[#3AB757] hover:bg-[#2b9241] disabled:opacity-60 disabled:cursor-not-allowed text-white rounded-xl font-semibold uppercase tracking-wider text-xs flex items-center justify-center gap-2"
            >
              <Check size={16} /> Accept
            </button>
            <button
              data-testid="second-order-decline-btn"
              onClick={handleSecondOrderDecline}
              disabled={secondOrderBusy}
              aria-busy={secondOrderPending === 'decline'}
              className="flex-1 py-3 bg-[#2C2C2C] border border-[#363636] text-[#9C9C9C] rounded-xl font-semibold uppercase tracking-wider text-xs flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
            >
              <X size={16} /> Decline
            </button>
          </div>
        </div>
      )}
      <AnimatePresence>
        {broadcastOrder && (
        <motion.div
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.9 }}
          className="fixed inset-0 z-50 flex items-center justify-center p-6 bg-black/85"
        >
          <div
            data-testid="broadcast-offer"
            data-order-id={broadcastOrder.id}
            className="bg-[#252525] border border-[#363636] rounded-2xl w-full max-w-sm p-8 text-center"
          >
            <div className="w-20 h-20 bg-[#E23744] rounded-full flex items-center justify-center mx-auto mb-6 animate-bounce shadow-2xl shadow-[#E23744]/20">
              <Bell size={40} className="text-white" />
            </div>

            <h2 className="font-heading text-2xl font-bold text-white mb-2">New Delivery!</h2>
            {broadcastOrder.customer_name ? (
              <p className="text-white text-base font-bold mb-1">{broadcastOrder.customer_name}</p>
            ) : null}
            <p className="text-[#9C9C9C] text-xs font-medium tracking-wide mb-2">
              Distance: {broadcastOrder.distance_km ?? '?'} km
            </p>
            {(() => {
              const payout = resolveOrderDisplayEarning(
                {
                  rider_earning: broadcastOrder.rider_earning,
                  distance_km: broadcastOrder.distance_km,
                  created_at:
                    typeof broadcastOrder.created_at === 'string'
                      ? broadcastOrder.created_at
                      : undefined,
                },
                payoutConfig,
              );
              return (
                <div className="mb-8">
                  <p className="text-[#3AB757] text-2xl font-bold">₹{payout}</p>
                </div>
              );
            })()}

            <div className="flex gap-4">
              <button
                data-testid="broadcast-accept-btn"
                onClick={handleAccept}
                className="flex-1 py-4 bg-[#3AB757] hover:bg-[#2b9241] text-white rounded-xl font-semibold uppercase tracking-wider text-xs flex items-center justify-center gap-2 hover:scale-105 active:scale-95 transition-all shadow-lg shadow-[#3AB757]/20"
              >
                <Check size={18} /> Accept
              </button>
              <button
                data-testid="broadcast-reject-btn"
                onClick={handleReject}
                className="flex-1 py-4 bg-[#2C2C2C] border border-[#363636] text-[#9C9C9C] rounded-xl font-semibold uppercase tracking-wider text-xs flex items-center justify-center gap-2 hover:scale-105 active:scale-95 transition-all"
              >
                <X size={18} /> Reject
              </button>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
    </>
  );
}
