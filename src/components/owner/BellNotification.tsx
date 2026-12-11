'use client';

import { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Bell, Clock, X } from 'lucide-react';
import type { OrderRecord } from '@/types/orders';
import { formatFriendlyId } from '@/lib/formatFriendlyId';
import { REJECTION_REASONS } from '@/lib/orderBell';

interface BellNotificationProps {
  orders: OrderRecord[];
  onAccept: (orderId: string) => void | Promise<void>;
  onReject: (orderId: string, reason: string) => void | Promise<void>;
}

export default function BellNotification({ orders, onAccept, onReject }: BellNotificationProps) {
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  // Without this, a slow accept (e.g. Google Maps route lookup) leaves the
  // button looking dead with no feedback, inviting a double-click that fires
  // a second concurrent accept for the same order.
  const [accepting, setAccepting] = useState<Set<string>>(new Set());
  // S1-04: Reject is a bell action that requires a reason from a short list.
  const [rejectReasons, setRejectReasons] = useState<Record<string, string>>({});
  const [rejecting, setRejecting] = useState<Set<string>>(new Set());

  const handleAcceptClick = async (orderId: string) => {
    if (accepting.has(orderId)) return;
    setAccepting(prev => new Set(prev).add(orderId));
    try {
      await onAccept(orderId);
    } finally {
      setAccepting(prev => {
        const next = new Set(prev);
        next.delete(orderId);
        return next;
      });
    }
  };
  const handleRejectClick = async (orderId: string) => {
    const reason = rejectReasons[orderId];
    if (!reason || rejecting.has(orderId)) return;
    setRejecting(prev => new Set(prev).add(orderId));
    try {
      await onReject(orderId, reason);
    } finally {
      setRejecting(prev => {
        const next = new Set(prev);
        next.delete(orderId);
        return next;
      });
    }
  };

  const hasConfirmedOrders = orders.some(o => o.order_status === 'confirmed' && !dismissed.has(o.id));

  // Audio loop: play bell sound continuously while confirmed orders exist
  useEffect(() => {
    // If running in Electron, the bell popup plays the beep sound, so the main window doesn't need to beep to prevent duplicate audio!
    const isElectron = typeof window !== 'undefined' && !!(window as unknown as { electronAPI?: unknown }).electronAPI;
    if (isElectron) return;

    if (hasConfirmedOrders) {
      const audio = new Audio('/audio/new-order.mp3');
      audio.loop = true;
      
      const playPromise = audio.play();
      if (playPromise !== undefined) {
        playPromise.catch(error => {
          console.warn('Playback prevented by browser policy:', error);
        });
      }

      return () => {
        audio.pause();
        audio.currentTime = 0;
      };
    }
  }, [hasConfirmedOrders]);

  if (!hasConfirmedOrders) return null;

  return (
    <AnimatePresence>
      <motion.div
        initial={{ y: -100, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: -100, opacity: 0 }}
        className="fixed top-4 right-4 z-50 max-w-sm w-full space-y-3"
      >
        {orders
          .filter(o => o.order_status === 'confirmed' && !dismissed.has(o.id))
          .map((order) => (
            <motion.div
              key={order.id}
              layout
              data-testid="new-order-popup"
              className="bg-white border border-red-200 rounded-2xl shadow-2xl shadow-red-500/10 p-5"
            >
              <div className="flex items-start justify-between mb-3">
                <div className="flex items-center gap-2">
                  <Bell size={16} className="text-red-500 animate-pulse" />
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-red-500">
                    New Order {formatFriendlyId(order.friendly_id, order.id)}
                  </span>
                </div>
                <button
                  data-testid="close-new-order-popup"
                  onClick={() => setDismissed(prev => new Set(prev).add(order.id))}
                  className="p-1 text-slate-300 hover:text-slate-600"
                >
                  <X size={14} />
                </button>
              </div>

              <div className="space-y-2 mb-4">
                <p className="text-sm font-semibold text-slate-800">{order.customer_name}</p>
                <p className="text-[10px] font-bold text-slate-400">{order.customer_phone}</p>
                <div className="flex flex-wrap gap-1">
                  {order.items.map((item, i) => (
                    <span key={i} className="text-[9px] bg-slate-50 px-2 py-0.5 rounded-md text-slate-600 font-bold">
                      {item.quantity}x {item.name}
                    </span>
                  ))}
                </div>
                <p className="text-lg font-semibold text-slate-900">INR {order.total_amount}</p>
              </div>

              <div className="flex items-center gap-1 text-[10px] font-bold text-slate-400 mb-2">
                <Clock size={12} />
                Auto-cancel in 5 min
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => handleAcceptClick(order.id)}
                  disabled={accepting.has(order.id) || rejecting.has(order.id)}
                  className="flex-1 min-w-[120px] py-2.5 bg-green-500 hover:bg-green-600 text-white rounded-xl text-[10px] font-semibold uppercase tracking-wide transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {accepting.has(order.id) ? 'Accepting\u2026' : 'Accept Order'}
                </button>
                <select
                  aria-label={`Reject reason for order ${order.id}`}
                  value={rejectReasons[order.id] ?? ''}
                  onChange={(e) =>
                    setRejectReasons(prev => ({ ...prev, [order.id]: e.target.value }))
                  }
                  disabled={rejecting.has(order.id) || accepting.has(order.id)}
                  className="flex-1 min-w-[120px] py-2.5 px-2 border border-slate-200 rounded-xl text-[10px] font-semibold text-slate-600 bg-white disabled:opacity-60"
                >
                  <option value="">Reject reason&hellip;</option>
                  {REJECTION_REASONS.map((reason) => (
                    <option key={reason} value={reason}>
                      {reason}
                    </option>
                  ))}
                </select>
                <button
                  onClick={() => handleRejectClick(order.id)}
                  disabled={
                    !rejectReasons[order.id] ||
                    rejecting.has(order.id) ||
                    accepting.has(order.id)
                  }
                  className="py-2.5 px-4 bg-red-500 hover:bg-red-600 text-white rounded-xl text-[10px] font-semibold uppercase tracking-wide transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {rejecting.has(order.id) ? 'Rejecting\u2026' : 'Reject'}
                </button>
              </div>
            </motion.div>
          ))}
      </motion.div>
    </AnimatePresence>
  );
}
