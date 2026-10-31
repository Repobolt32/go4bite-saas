"use client";

import { Home, Utensils, ShoppingCart, type LucideIcon } from 'lucide-react';

export type CustomerTab = 'home' | 'menu' | 'cart';

interface CustomerBottomNavProps {
  activeTab: CustomerTab;
  onSelect: (tab: CustomerTab) => void;
  cartCount: number;
}

const TABS: { id: CustomerTab; label: string; Icon: LucideIcon }[] = [
  { id: 'home', label: 'Home', Icon: Home },
  { id: 'menu', label: 'Menu', Icon: Utensils },
  { id: 'cart', label: 'Cart', Icon: ShoppingCart },
];

export default function CustomerBottomNav({ activeTab, onSelect, cartCount }: CustomerBottomNavProps) {
  return (
    <nav
      aria-label="Customer navigation"
      className="fixed bottom-0 left-0 right-0 z-50 bg-white border-t border-store-muted/15 pb-[env(safe-area-inset-bottom)]"
    >
      <div className="max-w-md mx-auto grid grid-cols-3">
        {TABS.map(({ id, label, Icon }) => {
          const isActive = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelect(id)}
              aria-current={isActive ? 'page' : undefined}
              className={`relative flex flex-col items-center gap-1 py-2.5 text-[10px] font-semibold transition-colors ${
                isActive ? 'text-store-pill' : 'text-store-muted'
              }`}
            >
              <span className="relative">
                <Icon size={22} aria-hidden="true" />
                {id === 'cart' && cartCount > 0 && (
                  <span className="absolute -top-1.5 -right-2.5 bg-store-accent text-white text-[9px] font-bold min-w-[16px] h-4 px-1 rounded-full flex items-center justify-center">
                    {cartCount}
                  </span>
                )}
              </span>
              <span>{label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
