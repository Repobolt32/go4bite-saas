'use client';

import { useEffect, useRef } from 'react';
import { AlertTriangle, Search, X } from 'lucide-react';
import type { CancelledOrder, CancelledOrdersPage } from '@/lib/cancelledOrdersRead';
import CancelledOrderCard from './CancelledOrderCard';
import { DEFAULT_RETURN_FORCE_CLOSE_MINUTES } from '@/lib/returnPolicy';

interface CancelledOrdersSectionProps {
  data: CancelledOrdersPage;
  searchValue: string;
  onSearchValueChange: (value: string) => void;
  searching?: boolean;
  onLoadMore?: () => void;
  loadingMore?: boolean;
  loadMoreError?: string | null;
  onReturnResolved?: () => void;
  forceCloseMinutes?: number;
}

function buildDisplayOrders(data: CancelledOrdersPage): CancelledOrder[] {
  if (!data.linkedOrder) return data.orders;
  if (data.orders.some((order) => order.id === data.linkedOrder?.id)) {
    return data.orders;
  }
  return [data.linkedOrder, ...data.orders];
}

export default function CancelledOrdersSection({
  data,
  searchValue,
  onSearchValueChange,
  searching = false,
  onLoadMore,
  loadingMore = false,
  loadMoreError = null,
  onReturnResolved,
  forceCloseMinutes = DEFAULT_RETURN_FORCE_CLOSE_MINUTES,
}: CancelledOrdersSectionProps) {
  const highlightedCardRef = useRef<HTMLDivElement | null>(null);
  const displayOrders = buildDisplayOrders(data);
  const hasSearch = searchValue.trim().length > 0;

  useEffect(() => {
    if (!data.highlightedId) return;
    highlightedCardRef.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, [data.highlightedId]);

  return (
    <section aria-labelledby="cancelled-orders-heading" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3
          id="cancelled-orders-heading"
          className="text-sm font-semibold text-slate-400 uppercase tracking-[0.08em] flex items-center gap-3"
        >
          <AlertTriangle size={16} className="text-red-500" /> Cancelled ({displayOrders.length})
        </h3>

        <div className="relative w-full sm:w-80">
          <Search
            size={14}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
          />
          <input
            type="search"
            data-testid="cancelled-search-input"
            aria-label="Search cancelled orders"
            placeholder="Search cancelled (order id, name, phone)"
            value={searchValue}
            onChange={(e) => onSearchValueChange(e.target.value)}
            className="w-full pl-8 pr-8 py-2 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-700 placeholder:text-slate-400 focus:outline-none focus:border-primary"
          />
          {searchValue.length > 0 && (
            <button
              type="button"
              data-testid="cancelled-search-clear"
              aria-label="Clear cancelled search"
              onClick={() => onSearchValueChange('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
            >
              <X size={14} />
            </button>
          )}
        </div>
      </div>

      {searching && displayOrders.length === 0 ? (
        <div
          role="status"
          className="text-center py-12 bg-slate-50/50 rounded-[2rem] border border-dashed border-slate-200"
        >
          <p className="text-slate-400 font-bold uppercase tracking-wide text-xs">
            Searching cancelled orders...
          </p>
        </div>
      ) : displayOrders.length === 0 ? (
        <div className="text-center py-12 bg-slate-50/50 rounded-[2rem] border border-dashed border-slate-200 space-y-1">
          <p className="text-slate-400 font-bold uppercase tracking-wide text-xs">
            {hasSearch ? 'No cancelled orders match your search' : 'No cancelled orders'}
          </p>
          {hasSearch && data.query && (
            <p className="text-xs text-slate-400">No matches for &ldquo;{data.query}&rdquo;</p>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {displayOrders.map((order) => {
            const isHighlighted = data.highlightedId === order.id;
            return (
              <div
                key={order.id}
                ref={isHighlighted ? highlightedCardRef : undefined}
                className="min-w-0"
              >
                <CancelledOrderCard
                  order={order}
                  returnRow={data.returns[order.id]}
                  highlighted={isHighlighted}
                  onReturnResolved={onReturnResolved}
                  forceCloseMinutes={forceCloseMinutes}
                />
              </div>
            );
          })}
        </div>
      )}

      {data.nextPage !== null && onLoadMore && (
        <div className="flex flex-col items-center gap-2 pt-2">
          <button
            type="button"
            onClick={onLoadMore}
            disabled={loadingMore}
            className="px-5 py-2.5 rounded-full border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 transition-colors"
          >
            {loadingMore ? 'Loading...' : 'Load more'}
          </button>
          {loadMoreError && (
            <p className="text-xs font-medium text-red-600">{loadMoreError}</p>
          )}
        </div>
      )}
    </section>
  );
}
