"use client";

import { useState, useEffect, useMemo } from 'react';
import { useMenu } from '@/hooks/useMenu';
import { useCart } from '@/hooks/useCart';
import { Category, HomeMenuData } from '@/types/menu';
import Header from '@/components/Header';
import LiveOrderBanner from '@/components/LiveOrderBanner';
import LicenseLock from '@/components/LicenseLock';
import FloatingCart from '@/components/FloatingCart';
import HomeFeed from '@/components/HomeFeed';
import Hero from '@/components/Hero';
import InstallPrompt from '@/components/InstallPrompt';
import MenuView from '@/components/MenuView';
import CartView from '@/components/CartView';
import CustomerBottomNav, { type CustomerTab } from '@/components/CustomerBottomNav';
import { getPublicLicenseState } from '@/app/actions/licenseActions';
import { useDishRatings } from '@/hooks/useDishRatings';
import { filterVegItems } from '@/lib/menuFilter';

interface HomeClientProps {
  tenantId: string;
  initial: HomeMenuData | null;
}

export default function HomeClient({ tenantId, initial }: HomeClientProps) {
  const [activeTab, setActiveTab] = useState<CustomerTab>('home');
  const [activeCategory, setActiveCategory] = useState<Category | 'All'>('All');
  const [locked, setLocked] = useState(false);
  const fetched = useMenu(activeCategory, { enabled: initial === null });
  const { items, addToCart, removeFromCart, totalItems, totalPrice, reconcileCart } = useCart();
  const dishRatings = useDishRatings();
  const [vegOnly, setVegOnly] = useState(false);

  const categories = initial ? initial.categories : fetched.categories;
  const allMenuItems = initial ? initial.items : fetched.menuItems;
  const allItemIds = initial ? initial.allItemIds : fetched.allItemIds;
  const loading = initial ? false : fetched.loading;
  const loaded = initial ? true : fetched.loaded;

  const menuItems = useMemo(
    () =>
      activeCategory === 'All'
        ? allMenuItems
        : allMenuItems.filter((item) => item.category === activeCategory),
    [allMenuItems, activeCategory]
  );
  const visibleItems = useMemo(() => filterVegItems(menuItems, vegOnly), [menuItems, vegOnly]);

  useEffect(() => {
    let cancelled = false;
    getPublicLicenseState().then((d) => {
      if (!cancelled) setLocked(d.locked);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const getQuantity = (id: string) => items.find((i) => i.id === id)?.quantity || 0;

  // Self-heal stale carts: once the full menu has loaded, drop any saved lines
  // whose dish no longer exists (e.g. deleted by the owner). Only 'All' holds
  // the complete menu — category views are subsets — so guard on it. Reconciles
  // against ALL dish ids: out-of-stock dishes stay in the cart (checkout
  // re-validates server-side); only truly deleted dishes are pruned.
  useEffect(() => {
    if (!loaded || loading || activeCategory !== 'All') return;
    reconcileCart(allItemIds);
  }, [loaded, loading, activeCategory, allItemIds, reconcileCart]);

  return (
    <div className="customer-type min-h-screen bg-store-bg pb-40">
      <LiveOrderBanner key={tenantId} tenantId={tenantId} />
      <Header variant={activeTab === 'home' ? 'dark' : 'light'} />
      {locked && <LicenseLock variant="banner" />}

      <main>
        {activeTab === 'home' && (
          <>
            <Hero onExplore={() => setActiveTab('menu')} />
            <InstallPrompt />
            <HomeFeed
              items={visibleItems}
              loading={loading}
              getQuantity={getQuantity}
              onAdd={addToCart}
              onRemove={removeFromCart}
              onViewMenu={() => setActiveTab('menu')}
              ratings={dishRatings}
            />
          </>
        )}
        {activeTab === 'menu' && (
          <div className="customer-header-offset">
            <MenuView
              categories={categories}
              activeCategory={activeCategory}
              onSelectCategory={setActiveCategory}
              items={visibleItems}
              loading={loading}
              getQuantity={getQuantity}
              onAdd={addToCart}
              onRemove={removeFromCart}
              ratings={dishRatings}
              vegOnly={vegOnly}
              onToggleVegOnly={() => setVegOnly((v) => !v)}
            />
          </div>
        )}
        {activeTab === 'cart' && (
          <div className="customer-header-offset">
            <CartView
              items={items}
              totalPrice={totalPrice}
              onRemove={removeFromCart}
              onIncrease={addToCart}
              onBrowseMenu={() => setActiveTab('menu')}
            />
          </div>
        )}
      </main>

      {totalItems > 0 && <FloatingCart totalItems={totalItems} totalPrice={totalPrice} />}

      <CustomerBottomNav activeTab={activeTab} onSelect={setActiveTab} cartCount={totalItems} />
    </div>
  );
}
