"use client";

import { MenuItem } from "@/types/menu";
import MenuItemCard from "@/components/MenuItemCard";

interface MostOrderedStripProps {
  items: MenuItem[];
  getQuantity: (id: string) => number;
  onAdd: (item: MenuItem) => void;
  onRemove: (id: string) => void;
}

export default function MostOrderedStrip({
  items,
  getQuantity,
  onAdd,
  onRemove,
}: MostOrderedStripProps) {
  const mostOrdered = items.filter(
    (item) => item.tags.includes("Most Ordered") || item.tags.includes("Recommended")
  );

  if (mostOrdered.length === 0) return null;

  return (
    <section className="pb-6">
      <h2 className="font-display text-store-ink text-xl font-bold tracking-tight mb-4">
        Most Ordered
      </h2>
      <div className="overflow-x-auto hide-scrollbar">
        <div className="flex gap-4 pb-2">
          {mostOrdered.map((item) => (
            <div key={item.id} className="w-72 shrink-0">
              <MenuItemCard
                item={item}
                quantity={getQuantity(item.id)}
                onAdd={() => onAdd(item)}
                onRemove={() => onRemove(item.id)}
              />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
