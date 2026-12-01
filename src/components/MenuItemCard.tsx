"use client";

import { useState, type MouseEvent } from 'react';
import { MenuItem } from '@/types/menu';
import { Plus, Minus, ImageOff, Star } from 'lucide-react';
import Image from 'next/image';
import { motion } from 'framer-motion';
import { canOptimizeImageSrc } from '@/lib/imageOptimization';
import type { DishRatingSummary } from '@/types/ratings';

const DEFAULT_FOOD_IMAGE = '/images/food-placeholder.svg';

interface MenuItemCardProps {
  item: MenuItem;
  quantity: number;
  onAdd: () => void;
  onRemove: () => void;
  rating?: DishRatingSummary;
  priority?: boolean;
}

export default function MenuItemCard({ item, quantity, onAdd, onRemove, rating, priority = false }: MenuItemCardProps) {
  // Logic derivations based on feedback (UI only, no DB change)
  const isBestseller = item.tags.includes('Recommended') || item.tags.includes('Most Ordered');

  const [imgError, setImgError] = useState(false);
  
  const imageSrc = imgError ? DEFAULT_FOOD_IMAGE : (item.image_url || DEFAULT_FOOD_IMAGE);
  
  const isVeg = item.is_veg ?? true;

  const handleStepperDoubleClick = (event: MouseEvent<HTMLDivElement>) => {
    if (event.detail === 2) onAdd();
  };

  return (
    <div
      className="bento-card relative bg-store-card rounded-store-lg border border-store-muted/10 flex flex-row gap-4 p-4 h-full group text-left transition-all duration-200 hover:scale-[1.02] hover:shadow-[0_25px_40px_-10px_rgba(0,0,0,0.15)] hover:brightness-[1.05]"
    >
      {/* Left column — text-left, all content stacked in specified order */}
      <div className="flex flex-1 flex-col text-left min-w-0">
        {/* Bestseller badge — restyled to store accent */}
        {isBestseller && (
          <div className="inline-flex self-start bg-store-accent text-white px-2.5 py-1 rounded-store-pill text-[10px] font-semibold uppercase tracking-[0.08em] items-center gap-1 shadow-sm mb-2 font-body">
            <span role="img" aria-label="Bestseller Logo">🔥</span>
            Bestseller
          </div>
        )}

        {/* Veg dot + name row */}
        <div className="flex items-start gap-2">
          <div
            data-testid="veg-mark"
            data-veg={isVeg ? 'true' : 'false'}
            className={`mt-1.5 w-3.5 h-3.5 rounded-sm border-[1.5px] ${isVeg ? 'border-green-600' : 'border-amber-800'} flex items-center justify-center shrink-0`}
            aria-label={isVeg ? 'Vegetarian' : 'Non-vegetarian'}
          >
            {isVeg ? (
              <div className="w-1.5 h-1.5 rounded-full bg-green-600" />
            ) : (
              <div className="w-0 h-0 border-l-[3.5px] border-r-[3.5px] border-b-[6px] border-l-transparent border-r-transparent border-b-amber-800" />
            )}
          </div>
          <div className="flex flex-col min-w-0">
            <h3 className="font-display font-semibold text-[14px] leading-tight text-store-ink tracking-tight [text-wrap:balance]">
              {item.name}
            </h3>
          </div>
        </div>

        {/* Description — if present on item */}
        {item.description && (
          <p className="font-body text-[11px] leading-5 text-store-muted mt-1 line-clamp-2">
            {item.description}
          </p>
        )}

        {/* Category line */}
        <p className="font-body text-store-muted text-[10px] font-medium mt-1 uppercase tracking-wider">{item.category}</p>

        {/* Price row — anchored to bottom */}
        <div className="mt-auto pt-3 flex flex-wrap items-center gap-3">
          <span className="font-display text-base sm:text-lg font-bold text-store-ink tracking-tight min-w-0">
            Rs {item.price}
          </span>
          {rating && (
            <span data-testid="dish-rating" className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-600">
              <Star size={12} className="fill-amber-500 text-amber-500" aria-hidden="true" />
              {rating.average.toFixed(1)} ({rating.count})
            </span>
          )}
          {/* Fallback CTA when no thumb exists — keep action accessible */}
          {!item.image_url && (
            <div className="ml-auto min-w-0">
              {quantity > 0 ? (
                <div
                  className="flex items-center bg-white rounded-store-pill p-0.5 border border-store-muted/15 shadow-sm overflow-hidden"
                  onClick={handleStepperDoubleClick}
                >
                  <button
                    onClick={(event) => {
                      event.stopPropagation();
                      onRemove();
                    }}
                    aria-label={`Remove one ${item.name}`}
                    className="p-1.5 sm:p-2 hover:bg-store-bg rounded-full text-store-ink transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-store-accent focus-visible:ring-offset-2"
                  >
                    <Minus size={16} strokeWidth={3} aria-hidden="true" />
                  </button>
                  <span className="w-8 text-center font-bold text-sm text-store-ink font-body" aria-label={`Quantity: ${quantity}`}>{quantity}</span>
                  <button
                    onClick={(event) => {
                      event.stopPropagation();
                      onAdd();
                    }}
                    aria-label={`Add one more ${item.name}`}
                    className="p-1.5 sm:p-2 bg-store-accent text-white rounded-full shadow-md hover:opacity-90 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-store-accent focus-visible:ring-offset-2"
                  >
                    <Plus size={16} strokeWidth={3} aria-hidden="true" />
                  </button>
                </div>
              ) : (
                <button
                  onClick={onAdd}
                  aria-label={`Add ${item.name} to cart`}
                  className="bg-store-pill text-white rounded-store-pill px-5 py-2 text-[10px] font-semibold shadow-md hover:opacity-90 transition-all active:scale-95 flex items-center gap-1.5 font-body focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-store-accent focus-visible:ring-offset-2"
                >
                  Add <Plus size={14} strokeWidth={3} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Right thumb — exactly 80×80, rounded-store-md, CTA absolutely positioned */}
      {item.image_url && (
        <div className="relative shrink-0 self-start">
          <div className="w-20 h-20 rounded-store-md overflow-hidden relative bg-store-bg">
            {!imgError ? (
              <Image
                src={imageSrc}
                alt={item.name}
                fill
                className="object-cover transition-transform duration-700 group-hover:scale-110"
                sizes="80px"
                priority={priority}
                unoptimized={!canOptimizeImageSrc(imageSrc)}
                onError={() => setImgError(true)}
              />
            ) : (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-store-bg text-store-muted">
                 <ImageOff size={28} strokeWidth={1.5} />
                 <span className="text-[7px] uppercase tracking-widest font-black mt-1">Image Not Available</span>
              </div>
            )}
          </div>

          {/* CTA — pill at qty 0, round stepper at qty > 0, anchored over thumb bottom */}
          <div className="absolute -bottom-2 left-1/2 -translate-x-1/2">
            {quantity > 0 ? (
              <motion.div 
                initial={{ scale: 0.8, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                className="flex items-center bg-white rounded-store-pill p-0.5 border border-store-muted/15 shadow-lg overflow-hidden"
                onClick={handleStepperDoubleClick}
              >
                <button
                  onClick={(event) => {
                    event.stopPropagation();
                    onRemove();
                  }}
                  aria-label={`Remove one ${item.name}`}
                  className="p-1.5 hover:bg-store-bg rounded-full text-store-ink transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-store-accent focus-visible:ring-offset-2"
                >
                  <Minus size={14} strokeWidth={3} aria-hidden="true" />
                </button>
                <span className="w-7 text-center font-bold text-sm text-store-ink font-body" aria-label={`Quantity: ${quantity}`}>{quantity}</span>
                <button
                  onClick={(event) => {
                    event.stopPropagation();
                    onAdd();
                  }}
                  aria-label={`Add one more ${item.name}`}
                  className="p-1.5 bg-store-accent text-white rounded-full shadow-sm hover:opacity-90 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-store-accent focus-visible:ring-offset-2"
                >
                  <Plus size={14} strokeWidth={3} aria-hidden="true" />
                </button>
              </motion.div>
            ) : (
              <button
                onClick={onAdd}
                aria-label={`Add ${item.name} to cart`}
                className="bg-store-pill text-white rounded-store-pill px-4 py-1.5 text-xs font-semibold shadow-lg hover:opacity-90 transition-all active:scale-95 flex items-center gap-1 whitespace-nowrap font-body focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-store-accent focus-visible:ring-offset-2"
              >
                Add <Plus size={12} strokeWidth={3} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
