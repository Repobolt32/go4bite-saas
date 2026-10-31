'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { motion, AnimatePresence } from 'framer-motion';
import { ShoppingBag, ArrowRight } from 'lucide-react';
import { getOrdersByPhone } from '@/app/actions/trackActions';
import type { OrderSummary } from '@/types/orders';
import { logger } from '@/lib/logger';
import { readCustomerCache } from '@/lib/customerCache';
import { formatFriendlyId } from '@/lib/formatFriendlyId';

export default function LiveOrderBanner() {
    const [activeOrder, setActiveOrder] = useState<OrderSummary | null>(null);

    useEffect(() => {
        // readCustomerCache returns the current cache phone and falls back to
        // (and migrates) the legacy customer_phone key internally.
        const phone = readCustomerCache()?.phone;
        if (!phone) return;

        let cancelled = false;

        const checkActiveOrders = async () => {
            try {
                const orders = await getOrdersByPhone(phone);
                if (cancelled) return;
                const activeStatuses = ['confirmed', 'preparing', 'ready', 'out_for_delivery', 'created'];
                const active = orders.find(o => activeStatuses.includes(o.order_status || ''));
                if (cancelled) return;
                setActiveOrder(active || null);
            } catch (err) {
                if (cancelled) return;
                logger.error('[LiveOrderBanner] Failed to fetch active orders for banner:', err);
            }
        };

        checkActiveOrders();
        const interval = setInterval(checkActiveOrders, 30000);
        return () => {
            cancelled = true;
            clearInterval(interval);
        };
    }, []);

    if (!activeOrder) return null;

    return (
        <AnimatePresence>
            <motion.div
                initial={{ y: -50, opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                exit={{ y: -50, opacity: 0 }}
                className="fixed top-4 left-4 right-4 md:left-1/2 md:-translate-x-1/2 md:max-w-md z-50 bg-gray-900 text-white p-3.5 rounded-2xl shadow-2xl border border-gray-800 flex items-center justify-between gap-3"
            >
                <div className="flex items-center gap-3">
                    <div className="w-9 h-9 bg-primary/20 rounded-xl flex items-center justify-center text-primary font-bold">
                        <ShoppingBag size={18} />
                    </div>
                    <div>
                        <div className="flex items-center gap-2">
                            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                            <p className="text-xs font-black uppercase tracking-wider text-gray-400">Order in Progress</p>
                        </div>
                        <p className="text-sm font-bold text-white">{formatFriendlyId(activeOrder.friendly_id, activeOrder.id)}</p>
                    </div>
                </div>

                <Link
                    href={`/track/order/${activeOrder.id}`}
                    className="flex items-center gap-1.5 text-xs font-bold bg-primary hover:bg-primary/90 text-white px-3.5 py-2 rounded-xl transition-all shadow-md hover:shadow-lg active:scale-95"
                >
                    Track
                    <ArrowRight size={14} />
                </Link>
            </motion.div>
        </AnimatePresence>
    );
}
