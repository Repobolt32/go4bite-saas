"use client";

import { motion, AnimatePresence } from 'framer-motion';
import { Minus, Plus } from 'lucide-react';
import Image from 'next/image';
import type { CartItem } from '@/types/menu';

interface CartItemsProps {
  items: CartItem[];
  onRemove: (id: string) => void;
  onIncrease?: (item: CartItem) => void;
}

export default function CartItems({ items, onRemove, onIncrease }: CartItemsProps) {
  return (
    <ul className="divide-y divide-gray-50">
      <AnimatePresence mode="popLayout">
        {items.map((item) => (
          <motion.li
            key={item.id}
            layout
            initial={{ opacity: 0, x: -20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, scale: 0.95 }}
            className="p-4 flex items-center gap-4"
          >
            {item.image_url ? (
              <div className="relative w-16 h-16 rounded-xl overflow-hidden flex-shrink-0">
                <Image src={item.image_url} alt={item.name} fill sizes="4rem" className="object-cover" />
              </div>
            ) : (
              <div className="w-16 h-16 bg-gray-50 rounded-xl flex items-center justify-center text-gray-300 font-black text-xl">
                {item.name[0]}
              </div>
            )}

            <div className="flex-grow min-w-0">
              <h3 className="font-bold text-gray-900 truncate">{item.name}</h3>
              <p className="mt-0.5 text-sm font-medium text-gray-500">
                <span className="text-primary font-black">Rs {item.price}</span>
                <span className="mx-1.5 text-gray-300">·</span>
                <span className="font-black text-gray-900">Rs {item.price * item.quantity}</span>
              </p>
            </div>

            <div className="flex items-center rounded-xl border-2 border-primary/20 bg-primary/5 text-primary shrink-0">
              <button
                type="button"
                onClick={() => onRemove(item.id)}
                aria-label={
                  item.quantity === 1
                    ? `Remove ${item.name} from cart`
                    : `Decrease ${item.name} quantity`
                }
                className="p-2 hover:bg-primary/10 rounded-l-xl transition-colors"
              >
                <Minus size={14} strokeWidth={3} />
              </button>
              <span aria-live="polite" className="min-w-6 text-center text-sm font-black tabular-nums">
                {item.quantity}
              </span>
              {onIncrease && (
                <button
                  type="button"
                  onClick={() => onIncrease(item)}
                  aria-label={`Increase ${item.name} quantity`}
                  className="p-2 hover:bg-primary/10 rounded-r-xl transition-colors"
                >
                  <Plus size={14} strokeWidth={3} />
                </button>
              )}
            </div>
          </motion.li>
        ))}
      </AnimatePresence>
    </ul>
  );
}
