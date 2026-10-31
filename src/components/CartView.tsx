"use client";

import Link from 'next/link';
import { ShoppingBag } from 'lucide-react';
import CartItems from '@/components/CartItems';
import type { CartItem } from '@/types/menu';

interface CartViewProps {
  items: CartItem[];
  totalPrice: number;
  onRemove: (id: string) => void;
  onIncrease: (item: CartItem) => void;
  onBrowseMenu: () => void;
}

export default function CartView({ items, totalPrice, onRemove, onIncrease, onBrowseMenu }: CartViewProps) {
  if (items.length === 0) {
    return (
      <section aria-label="Cart" className="px-6 pt-4">
        <div className="bg-white rounded-bento border border-store-muted/10 p-10 text-center">
          <div className="inline-flex p-3 bg-store-bg rounded-full mb-4">
            <ShoppingBag className="text-store-muted" size={32} />
          </div>
          <p className="text-store-muted font-bold">Your cart is empty.</p>
          <button
            type="button"
            onClick={onBrowseMenu}
            className="mt-5 bg-store-pill text-white rounded-store-pill px-6 py-2.5 text-sm font-semibold"
          >
            Browse Menu
          </button>
        </div>
      </section>
    );
  }

  return (
    <section aria-label="Cart" className="px-6 pt-4">
      <h2 className="font-display text-lg font-bold text-store-ink mb-4">Your Cart</h2>
      <div className="bg-white rounded-bento border border-store-muted/10 overflow-hidden">
        <CartItems items={items} onRemove={onRemove} onIncrease={onIncrease} />
      </div>
      <div className="mt-4 bg-white rounded-bento border border-store-muted/10 p-4 flex items-center justify-between">
        <span className="text-xs font-bold uppercase tracking-widest text-store-muted">Total</span>
        <span className="text-xl font-black text-store-ink">Rs {totalPrice}</span>
      </div>
      <Link
        href="/checkout"
        className="mt-4 flex items-center justify-center gap-2 bg-store-pill text-white rounded-store-pill py-3.5 font-bold"
      >
        Checkout
      </Link>
    </section>
  );
}
