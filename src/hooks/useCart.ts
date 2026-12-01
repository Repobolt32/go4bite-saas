"use client";

import { useState, useCallback, useEffect } from 'react';
import { CartItem, MenuItem } from '@/types/menu';
import { logger } from '@/lib/logger';

const STORAGE_KEY = 'resto_cart_v2';
const LEGACY_KEY = 'resto_cart';
export const MAX_ITEM_QUANTITY = 20;

function clampQuantity(item: CartItem): CartItem {
  return item.quantity > MAX_ITEM_QUANTITY
    ? { ...item, quantity: MAX_ITEM_QUANTITY }
    : item;
}

function persistCart(items: CartItem[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Storage unavailable (quota/private mode); in-memory state still works.
  }
}

function isValidCartItem(item: unknown): item is CartItem {
  if (typeof item !== 'object' || item === null) return false;
  const c = item as Record<string, unknown>;
  return (
    typeof c.id === 'string' &&
    c.id.length > 0 &&
    typeof c.name === 'string' &&
    typeof c.price === 'number' &&
    Number.isFinite(c.price) &&
    c.price > 0 &&
    typeof c.quantity === 'number' &&
    Number.isFinite(c.quantity) &&
    Number.isInteger(c.quantity) &&
    c.quantity >= 1
  );
}

export const useCart = () => {
  const [items, setItems] = useState<CartItem[]>([]);
  const [mounted, setMounted] = useState(false);

  // Load from localStorage on mount with shape validation
  useEffect(() => {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          const valid = parsed.filter(isValidCartItem).map(clampQuantity);
          // drop invalid entries; if payload was entirely invalid, valid stays empty
          setItems(valid);
          if (valid.length !== parsed.length) {
            logger.warn('[useCart] Dropped invalid cart entries', { before: parsed.length, after: valid.length });
            // persist cleaned shape immediately to avoid re-hydrating corrupt data
            if (valid.length === 0) {
              localStorage.removeItem(STORAGE_KEY);
            } else {
              localStorage.setItem(STORAGE_KEY, JSON.stringify(valid));
            }
          }
        } else {
          logger.warn('[useCart] Cart storage shape invalid (not an array), discarding');
          localStorage.removeItem(STORAGE_KEY);
        }
      } catch (e) {
        logger.error('[useCart] Failed to parse cart storage', e);
        localStorage.removeItem(STORAGE_KEY);
      }
    } else {
      // No v2 entry: clean up legacy corrupt payload wholesale (version migration)
      const legacy = localStorage.getItem(LEGACY_KEY);
      if (legacy) {
        localStorage.removeItem(LEGACY_KEY);
      }
    }
    setMounted(true);
  }, []);

  // Save to localStorage on change
  useEffect(() => {
    if (mounted) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    }
  }, [items, mounted]);

  // BUG-027 / multi-tab sync: adopt cart writes made by other tabs. `storage`
  // events never fire in the tab that performed the write, so there is no
  // feedback loop. The referential-equality guard returns the previous array
  // when the incoming value is unchanged, which also prevents ping-pong writes.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== STORAGE_KEY) return;
      setItems((prev) => {
        if (!e.newValue) return prev.length === 0 ? prev : [];
        let next: CartItem[];
        try {
          const parsed = JSON.parse(e.newValue);
          next = Array.isArray(parsed) ? parsed.filter(isValidCartItem).map(clampQuantity) : [];
        } catch {
          next = [];
        }
        return JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
      });
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const addToCart = useCallback((item: MenuItem) => {
    setItems((prev) => {
      const existing = prev.find((i) => i.id === item.id);
      const next = existing
        ? prev.map((i) =>
            i.id === item.id
              ? { ...i, quantity: Math.min(i.quantity + 1, MAX_ITEM_QUANTITY) }
              : i
          )
        : [...prev, { ...item, quantity: 1 }];
      persistCart(next);
      return next;
    });
  }, []);

  const removeFromCart = useCallback((id: string) => {
    setItems((prev) => {
      const existing = prev.find((i) => i.id === id);
      const next =
        existing && existing.quantity > 1
          ? prev.map((i) =>
              i.id === id ? { ...i, quantity: i.quantity - 1 } : i
            )
          : prev.filter((i) => i.id !== id);
      persistCart(next);
      return next;
    });
  }, []);

  const clearCart = useCallback(() => {
    persistCart([]);
    setItems([]);
  }, []);

  // Drop cart lines whose menu item no longer exists. Call with the ids of ALL
  // live dishes (including unavailable ones) — out-of-stock dishes stay in the
  // cart (checkout re-validates server-side); only truly deleted ids are pruned.
  // Names/prices are snapshotted into localStorage, so without this a removed
  // dish lingers in the cart forever.
  const reconcileCart = useCallback((menuItems: (string | { id: string })[]) => {
    const validIds = new Set(menuItems.map((entry) => (typeof entry === 'string' ? entry : entry.id)));
    setItems((prev) => {
      const next = prev.filter((item) => validIds.has(item.id));
      if (next.length === prev.length) return prev;
      persistCart(next);
      return next;
    });
  }, []);

  const totalItems = items.reduce((sum, i) => {
    const q = Number.isFinite(i.quantity) && Number.isInteger(i.quantity) && i.quantity >= 1 ? i.quantity : 0;
    return sum + q;
  }, 0);
  const totalPrice = items.reduce((sum, i) => {
    const price = Number.isFinite(i.price) && i.price > 0 ? i.price : 0;
    const qty = Number.isFinite(i.quantity) && Number.isInteger(i.quantity) && i.quantity >= 1 ? i.quantity : 0;
    const val = price * qty;
    return sum + (Number.isFinite(val) ? val : 0);
  }, 0);

  return { 
    items: mounted ? items : [], 
    addToCart, 
    removeFromCart, 
    clearCart,
    reconcileCart,
    totalItems: mounted ? totalItems : 0, 
    totalPrice: mounted ? totalPrice : 0,
    mounted 
  };
};
