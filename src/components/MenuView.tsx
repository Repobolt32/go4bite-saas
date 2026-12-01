"use client";

import { Category, MenuItem } from '@/types/menu';
import CategoryTabs from '@/components/CategoryTabs';
import MenuItemCard from '@/components/MenuItemCard';
import type { DishRatingsMap } from '@/types/ratings';

interface MenuViewProps {
  categories: string[];
  activeCategory: Category | 'All';
  onSelectCategory: (category: Category | 'All') => void;
  items: MenuItem[];
  loading: boolean;
  getQuantity: (id: string) => number;
  onAdd: (item: MenuItem) => void;
  onRemove: (id: string) => void;
  ratings?: DishRatingsMap;
  vegOnly?: boolean;
  onToggleVegOnly?: () => void;
}

export default function MenuView({
  categories,
  activeCategory,
  onSelectCategory,
  items,
  loading,
  getQuantity,
  onAdd,
  onRemove,
  ratings,
  vegOnly,
  onToggleVegOnly,
}: MenuViewProps) {
  return (
    <section id="menu-section" aria-label="Menu" className="scroll-mt-6">
      <div className="mx-6 mt-2 flex flex-col desk:flex-row gap-8 items-start">
        <CategoryTabs categories={categories} activeCategory={activeCategory} onSelect={onSelectCategory} />
        <div className="flex-1 min-w-0 w-full">
          <div className="mb-4 flex justify-end">
            <button
              type="button"
              onClick={onToggleVegOnly}
              aria-pressed={vegOnly}
              className={`inline-flex items-center gap-2 rounded-store-pill px-4 py-2 text-[11px] font-bold uppercase tracking-wider border transition-colors ${vegOnly ? 'bg-green-600 border-green-600 text-white' : 'bg-white border-store-muted/20 text-store-ink'}`}
            >
              <span className="inline-block h-2.5 w-2.5 rounded-sm border border-current" />
              Veg only
            </button>
          </div>
          {loading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="bg-white rounded-bento h-64 animate-pulse border border-gray-100" />
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {items.map((item, index) => (
                <MenuItemCard
                  key={item.id}
                  item={item}
                  quantity={getQuantity(item.id)}
                  onAdd={() => onAdd(item)}
                  onRemove={() => onRemove(item.id)}
                  rating={ratings?.[item.id]}
                  priority={index < 3}
                />
              ))}
            </div>
          )}

          {!loading && items.length === 0 && (
            <div className="text-center py-20 px-8">
              <p className="text-xl font-bold text-gray-400">No dishes found in this category.</p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
