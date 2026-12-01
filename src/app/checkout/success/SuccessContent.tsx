'use client';

import { useState } from 'react';
import { motion } from 'framer-motion';
import Link from 'next/link';
import { AlertCircle, CheckCircle2, RefreshCw, Utensils, Copy, Check } from 'lucide-react';
import { getTrackingLink } from '@/app/actions/trackActions';

export default function SuccessContent({
  orderId,
  refundPending,
}: {
  orderId: string | null;
  refundPending: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [copyLoading, setCopyLoading] = useState(false);
  const trackHref = orderId ? `/track/order/${encodeURIComponent(orderId)}` : '/track';
  const noOrder = !orderId && !refundPending;

  const handleCopyLink = async () => {
    if (!orderId) return;
    setCopyLoading(true);
    try {
      const res = await getTrackingLink(orderId);
      if (res.success && res.url) {
        try {
          await navigator.clipboard.writeText(res.url);
        } catch {
          // Clipboard write might be restricted in some headless browsers
        }
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }
    } catch {
      // ignore
    } finally {
      setCopyLoading(false);
    }
  };

  return (
    <div className="customer-type min-h-screen bg-white flex flex-col items-center justify-center p-6 text-center">
      <motion.div
        initial={{ scale: 0 }}
        animate={{ scale: 1 }}
        transition={{ type: 'spring', stiffness: 260, damping: 20 }}
        className={`w-24 h-24 rounded-full flex items-center justify-center mb-8 ${
          refundPending ? 'bg-amber-50' : noOrder ? 'bg-slate-100' : 'bg-green-50'
        }`}
      >
        {refundPending ? (
          <RefreshCw size={48} className="text-amber-500" />
        ) : noOrder ? (
          <AlertCircle size={48} className="text-slate-400" />
        ) : (
          <CheckCircle2 size={48} className="text-green-500" />
        )}
      </motion.div>

      <motion.div
        initial={{ y: 20, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ delay: 0.2 }}
      >
        {refundPending ? (
          <>
            <h1 className="font-heading text-3xl font-bold text-gray-900 mb-2">Refund in progress</h1>
            <p className="text-gray-500 font-medium mb-12 max-w-sm mx-auto">
              Your payment was received, but this order had already been cancelled. A refund is being
              processed automatically — no action is needed.
            </p>
          </>
        ) : noOrder ? (
          <>
            <h1 className="font-heading text-3xl font-bold text-gray-900 mb-2">No order found</h1>
            <p className="text-gray-500 font-medium mb-12 max-w-sm mx-auto">
              We couldn&apos;t find this order. If you just placed one, open the tracking link you
              received or contact the restaurant.
            </p>
          </>
        ) : (
          <>
            <h1 className="font-heading text-3xl font-bold text-gray-900 mb-2">Order Placed!</h1>
            <p className="text-gray-500 font-medium mb-12 max-w-sm mx-auto">
              Thank you for your order. Your delicious meal is now being prepared. We&apos;ll update you soon!
            </p>
          </>
        )}

        <div className="space-y-4">
          <Link href={trackHref}>
            <motion.button
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              className="w-full sm:w-64 py-4 bg-primary text-white rounded-2xl font-bold flex items-center justify-center gap-2 shadow-xl shadow-primary/20"
            >
              <Utensils size={18} />
              Track Your Order
            </motion.button>
          </Link>

          {orderId && (
            <motion.button
              type="button"
              onClick={handleCopyLink}
              disabled={copyLoading}
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              className="w-full sm:w-64 py-3 bg-white text-gray-700 border border-gray-200 rounded-2xl font-bold flex items-center justify-center gap-2 shadow-sm hover:bg-gray-50 transition-colors"
            >
              {copied ? (
                <>
                  <Check size={18} className="text-emerald-500" />
                  <span className="text-emerald-600 font-bold">Copied!</span>
                </>
              ) : (
                <>
                  <Copy size={18} />
                  <span>Copy tracking link</span>
                </>
              )}
            </motion.button>
          )}

          <Link href="/">
            <motion.button
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              className="w-full sm:w-64 py-4 bg-gray-50 text-gray-900 rounded-2xl font-bold flex items-center justify-center gap-2 border-2 border-gray-100 transition-colors"
            >
              Back to Menu
            </motion.button>
          </Link>

          <p className="text-xs font-bold text-gray-300 uppercase tracking-widest pt-4">
            {refundPending ? 'Refund Processing' : noOrder ? 'No Order' : 'Order Processed Successfully'}
          </p>
        </div>
      </motion.div>

      <motion.div
        animate={{ scale: [1, 1.1, 1], rotate: [0, 5, -5, 0] }}
        transition={{ duration: 10, repeat: Infinity }}
        className="absolute top-10 right-10 opacity-5 pointer-events-none"
      >
        <Utensils size={120} />
      </motion.div>
    </div>
  );
}
