"use client";

import { useCart } from '@/hooks/useCart';
import { ShoppingBag } from 'lucide-react';
import CartItems from '@/components/CartItems';

export default function CheckoutSummary() {
  const { items, addToCart, removeFromCart, mounted } = useCart();

  if (!mounted) return (
    <div className="bg-white p-8 rounded-bento border border-gray-100 flex items-center justify-center">
      <div className="animate-pulse flex space-x-4">
        <div className="rounded-full bg-gray-200 h-10 w-10"></div>
        <div className="flex-1 space-y-6 py-1">
          <div className="h-2 bg-gray-200 rounded"></div>
        </div>
      </div>
    </div>
  );

  if (items.length === 0) {
    return (
      <div className="bg-white p-8 rounded-bento border border-gray-100 text-center">
        <div className="inline-flex p-3 bg-gray-50 rounded-full mb-4">
          <ShoppingBag className="text-gray-300" size={32} />
        </div>
        <p className="text-gray-400 font-bold">Your cart is empty.</p>
      </div>
    );
  }

  return (
    <div className="bg-white rounded-bento border border-gray-100 shadow-sm overflow-hidden">
      <CartItems items={items} onRemove={removeFromCart} onIncrease={addToCart} />
    </div>
  );
}
