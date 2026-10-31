"use client";

import { Category } from '@/types/menu';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

interface CategoryTabsProps {
  categories: string[];
  activeCategory: Category | 'All';
  onSelect: (category: Category | 'All') => void;
}

export default function CategoryTabs({ categories, activeCategory, onSelect }: CategoryTabsProps) {
  const allCategories: (Category | 'All')[] = ['All', ...(categories as Category[])];

  const pillBase =
    "px-5 py-2.5 rounded-store-pill text-[12px] font-semibold whitespace-nowrap transition-all duration-200";

  return (
    <>
      {/* Desktop: sticky left rail — visible at >=900px */}
      <nav
        aria-label="Category navigation"
        className="hidden desk:flex desk:flex-col gap-2 w-48 shrink-0 sticky top-6 self-start max-h-[calc(100vh-3rem)] overflow-y-auto pr-1"
      >
        {allCategories.map((category) => (
          <button
            key={category}
            onClick={() => onSelect(category)}
            className={cn(
              pillBase,
              "w-full text-left",
              activeCategory === category
                ? "bg-store-pill text-white shadow-sm"
                : "bg-white text-store-muted hover:bg-store-card hover:text-store-ink border border-transparent hover:border-store-pill/10"
            )}
          >
            {category}
          </button>
        ))}
      </nav>

      {/* Mobile: horizontal pill strip — visible below 900px */}
      <div className="flex desk:hidden overflow-x-auto hide-scrollbar gap-3 pb-1 -mx-1 px-1 w-full">
        {allCategories.map((category) => (
          <button
            key={category}
            onClick={() => onSelect(category)}
            className={cn(
              pillBase,
              activeCategory === category
                ? "bg-store-pill text-white shadow-sm"
                : "bg-white text-store-muted hover:bg-store-card hover:text-store-ink border border-slate-100"
            )}
          >
            {category}
          </button>
        ))}
      </div>
    </>
  );
}
