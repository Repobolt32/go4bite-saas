"use client";

import type { ReactNode } from 'react';
import { motion } from 'framer-motion';
import Link from 'next/link';
import { Search } from 'lucide-react';
import { restaurant } from '../../config/restaurant';
import { markNavClick } from '@/lib/perf';
import HeaderLocationChip from '@/components/HeaderLocationChip';
import type { DeliveryFeeConfig } from '@/lib/deliveryFee';

export default function Header({
  variant = 'dark',
  rightSlot,
  tenantId,
  restoCoords,
  feeConfig,
}: {
  variant?: 'dark' | 'light';
  rightSlot?: ReactNode;
  tenantId?: string | null;
  restoCoords?: { lat: number; lng: number } | null;
  feeConfig?: DeliveryFeeConfig | null;
}) {
  const isDark = variant === 'dark';

  return (
    <header className="absolute top-0 left-0 right-0 z-50 pt-[clamp(0.75rem,3vw,1.5rem)] pb-6 px-6 md:px-12 flex items-center justify-between pointer-events-none">
      <div className="pointer-events-auto flex min-w-0 flex-col items-start">
        <Link href="/" onClick={() => markNavClick('/')} prefetch={true}>
          <div className={`text-xl sm:text-2xl md:text-4xl font-black tracking-tight mb-2 ${isDark ? "text-white" : "text-gray-900"}`}>
            {restaurant.name}
          </div>
        </Link>
        {tenantId ? (
          <div className="min-w-0 max-w-[65vw] sm:max-w-xs md:max-w-md">
            <HeaderLocationChip
              tenantId={tenantId}
              variant={variant}
              restoCoords={restoCoords}
              feeConfig={feeConfig}
            />
          </div>
        ) : null}
      </div>

      {rightSlot ? (
        <div className="pointer-events-auto">{rightSlot}</div>
      ) : (
        <Link href="/track" className="pointer-events-auto" onClick={() => markNavClick('/track')} prefetch={true}>
          <motion.button
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.95 }}
            className={`flex items-center justify-center rounded-full transition-colors shadow-lg px-3 py-1.5 sm:px-4 sm:py-2 md:px-6 md:py-3 ${
              isDark ? 'bg-white text-gray-900' : 'bg-gray-900 text-white'
            }`}
            style={{ letterSpacing: "0.2px" }}
            aria-label="Track Order"
          >
            <Search size={18} className={isDark ? "text-gray-900" : "text-white"} aria-hidden="true" />
            <span className="text-[12px] sm:text-[13px] md:text-[14px] font-bold ml-2">Track Order</span>
          </motion.button>
        </Link>
      )}
    </header>
  );
}
