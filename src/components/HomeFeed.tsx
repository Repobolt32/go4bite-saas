"use client";

import { MenuItem } from '@/types/menu';
import MenuItemCard from '@/components/MenuItemCard';
import type { DishRatingsMap } from '@/types/ratings';

interface HomeFeedProps {
  items: MenuItem[];
  loading: boolean;
  getQuantity: (id: string) => number;
  onAdd: (item: MenuItem) => void;
  onRemove: (id: string) => void;
  onViewMenu: () => void;
  ratings?: DishRatingsMap;
}

export default function HomeFeed({ items, loading, getQuantity, onAdd, onRemove, onViewMenu, ratings }: HomeFeedProps) {
  const featured = items.filter(
    (item) => item.tags.includes('Most Ordered') || item.tags.includes('Recommended')
  );

  return (
    <section aria-label="Home">
      <div className="px-6 pt-6">
        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="bg-white rounded-store-lg h-40 animate-pulse border border-store-muted/10" />
            ))}
          </div>
        ) : featured.length > 0 ? (
          <>
            <div className="flex items-center justify-between mb-4">
              <h2 className="font-display text-lg font-bold text-store-ink tracking-tight">Highly Ordered</h2>
              <button
                type="button"
                onClick={onViewMenu}
                className="font-body text-[11px] font-semibold text-store-accent"
              >
                View full menu →
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {featured.map((item, index) => (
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
          </>
        ) : (
          <div className="text-center py-16">
            <p className="text-store-muted font-bold">No featured dishes yet.</p>
            <button
              type="button"
              onClick={onViewMenu}
              className="mt-4 font-body text-[12px] font-semibold text-store-accent"
            >
              Browse the menu →
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
