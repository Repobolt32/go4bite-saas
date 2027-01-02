'use client';

import { CheckCircle2, History, Search, X } from 'lucide-react';
import type { CompletedOrder, CompletedOrdersPage } from '@/lib/completedOrdersRead';
import { formatFriendlyId } from '@/lib/formatFriendlyId';
import { formatDateTime } from '@/lib/weekRange';
import ReportRangePicker from '@/components/admin/ReportRangePicker';
import { formatRefundFooter } from './CancelledOrderCard';

interface AllOrdersTableProps {
  data: CompletedOrdersPage | null;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  onLoadMore?: () => void;
  loadingMore?: boolean;
  loadMoreError?: string | null;
  searchValue?: string;
  onSearchValueChange?: (value: string) => void;
  range?: { start: string; end: string } | null;
  onRangeSelect?: (range: { start: string; end: string }) => void;
}

function formatItemsSummary(items: CompletedOrder['items']): string {
  if (!items || items.length === 0) return '—';
  return items.map((item) => `${item.quantity}x ${item.name}`).join(', ');
}

function formatRiderLabel(order: CompletedOrder): string {
  const riderName = order.riders?.name;
  const riderPhone = order.riders?.phone ?? order.rider_phone;
  if (riderName) {
    return riderPhone ? `${riderName} (${riderPhone})` : riderName;
  }
  if (riderPhone) return riderPhone;
  if (order.manual_dispatch) return 'Dispatch';
  return 'Unassigned';
}

function formatPaymentLabel(order: CompletedOrder): string {
  if (order.payment_method === 'cod') return 'COD';
  if (order.payment_status === 'refunded') return 'Refunded (Paid online)';
  if (order.payment_status === 'paid') return 'Paid online';
  return 'Online';
}

export default function CompletedOrdersTable({
  data,
  loading = false,
  error = null,
  onRetry,
  onLoadMore,
  loadingMore = false,
  loadMoreError = null,
  searchValue = '',
  onSearchValueChange,
  range = null,
  onRangeSelect,
}: AllOrdersTableProps) {
  const orders = data?.orders ?? [];
  const count = orders.length;
  const hasSearch = searchValue.trim().length > 0;

  return (
    <section
      aria-labelledby="all-orders-heading"
      data-testid="all-orders-section"
      className="space-y-4 min-w-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2
          id="all-orders-heading"
          className="text-sm font-semibold text-slate-400 uppercase tracking-[0.08em] flex items-center gap-3"
        >
          <History size={16} className="text-slate-500" /> All Orders ({count})
        </h2>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full sm:w-64">
            <Search
              size={14}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
            />
            <input
              type="search"
              data-testid="all-orders-search-input"
              aria-label="Search all orders"
              placeholder="Search order id, name, phone"
              value={searchValue}
              onChange={(e) => onSearchValueChange?.(e.target.value)}
              className="w-full pl-8 pr-8 py-2 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-700 placeholder:text-slate-400 focus:outline-none focus:border-primary"
            />
            {searchValue.length > 0 && (
              <button
                type="button"
                data-testid="all-orders-search-clear"
                aria-label="Clear all orders search"
                onClick={() => onSearchValueChange?.('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
              >
                <X size={14} />
              </button>
            )}
          </div>

          {onRangeSelect && (
            <ReportRangePicker
              start={range?.start}
              end={range?.end}
              onRangeSelect={onRangeSelect}
              disabled={loading}
            />
          )}
        </div>
      </div>

      {loading && orders.length === 0 ? (
        <div
          role="status"
          className="text-center py-16 bg-slate-50/50 rounded-[2rem] border border-dashed border-slate-200"
        >
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Loading all orders...
          </p>
        </div>
      ) : error && orders.length === 0 ? (
        <div className="text-center py-14 bg-red-50/40 rounded-[2rem] border border-red-200 space-y-3">
          <p className="text-xs font-semibold text-red-600">{error}</p>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="px-4 py-2 rounded-full border border-red-200 bg-white text-xs font-semibold text-red-700 hover:bg-red-50 transition-colors"
            >
              Retry
            </button>
          )}
        </div>
      ) : orders.length === 0 ? (
        <div className="text-center py-16 bg-slate-50/50 rounded-[2rem] border border-dashed border-slate-200 space-y-1">
          <p className="text-slate-500 font-bold uppercase tracking-wide text-xs">
            No orders in this range
          </p>
          {hasSearch && data?.query && (
            <p className="text-xs text-slate-400">
              No orders match &ldquo;{data.query}&rdquo;
            </p>
          )}
        </div>
      ) : (
        <div className="glass-card rounded-2xl border border-slate-200/80 overflow-hidden w-full min-w-0">
          <div className="overflow-x-auto w-full">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/60">
                  <th className="px-4 py-3 text-[10px] font-semibold uppercase tracking-wide text-slate-400 whitespace-nowrap">
                    Order
                  </th>
                  <th className="px-4 py-3 text-[10px] font-semibold uppercase tracking-wide text-slate-400 whitespace-nowrap">
                    Customer
                  </th>
                  <th className="px-4 py-3 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                    Items
                  </th>
                  <th className="px-4 py-3 text-[10px] font-semibold uppercase tracking-wide text-slate-400 whitespace-nowrap">
                    Total
                  </th>
                  <th className="px-4 py-3 text-[10px] font-semibold uppercase tracking-wide text-slate-400 whitespace-nowrap">
                    Rider / Dispatch
                  </th>
                  <th className="px-4 py-3 text-[10px] font-semibold uppercase tracking-wide text-slate-400 whitespace-nowrap">
                    Placed
                  </th>
                </tr>
              </thead>
              <tbody>
                {orders.map((order, idx) => {
                  const isCancelled = order.order_status === 'cancelled';
                  const isAutoCompleted = Boolean(order.auto_completed_at);
                  const riderLabel = formatRiderLabel(order);
                  const placedAtLabel = formatDateTime(order.created_at);
                  const refundFooter = isCancelled
                    ? formatRefundFooter({
                        payment_method: order.payment_method,
                        payment_status: order.payment_status,
                        refund_status: order.refund_status ?? null,
                        refunded_amount: order.refunded_amount ?? null,
                        cancellation_refund_amount: order.cancellation_refund_amount ?? null,
                      })
                    : null;

                  return (
                    <tr
                      key={order.id}
                      data-testid="all-orders-row"
                      data-order-id={order.id}
                      data-friendly-id={order.friendly_id ?? ''}
                      data-status={order.order_status ?? ''}
                      className={`border-b border-slate-100 last:border-0 align-top ${
                        idx % 2 === 0 ? 'bg-white' : 'bg-slate-50/40'
                      }`}
                    >
                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <div className="flex flex-col items-start gap-1">
                          <span className="font-mono text-sm font-bold text-slate-900">
                            {formatFriendlyId(order.friendly_id, order.id)}
                          </span>
                          {isCancelled ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-50 text-rose-700 border border-rose-200 uppercase">
                              Cancelled
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 uppercase">
                              <CheckCircle2 size={10} /> Delivered
                            </span>
                          )}
                          {!isCancelled && isAutoCompleted && (
                            <span
                              data-testid="auto-completed-badge"
                              className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-sky-50 text-sky-700 border border-sky-200"
                            >
                              Auto-completed
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3.5">
                        <p className="text-sm font-semibold text-slate-800 whitespace-nowrap">
                          {order.customer_name}
                        </p>
                        {order.customer_phone && (
                          <p className="text-xs font-medium text-slate-500 whitespace-nowrap mt-0.5">
                            {order.customer_phone}
                          </p>
                        )}
                      </td>

                      <td className="px-4 py-3.5 text-xs text-slate-600 max-w-xs">
                        <p className="line-clamp-2">{formatItemsSummary(order.items)}</p>
                      </td>

                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <div className="flex flex-col items-start gap-1">
                          <span className="font-mono text-sm font-bold text-slate-900">
                            ₹{Number(order.total_amount ?? 0)}
                          </span>
                          <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                            {formatPaymentLabel(order)}
                          </span>
                          {refundFooter && (
                            <span
                              data-testid="all-orders-refund-line"
                              className="text-[10px] font-bold uppercase tracking-wide text-rose-700"
                            >
                              {refundFooter}
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3.5 text-xs text-slate-600">
                        <div className="flex flex-col items-start gap-1">
                          <span className="font-medium text-slate-700 whitespace-nowrap">
                            {riderLabel}
                          </span>
                          {!isCancelled && order.manual_dispatch && order.riders?.name && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-600">
                              Dispatch
                            </span>
                          )}
                          {!isCancelled && order.delivery_override_at && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                              Owner override
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3.5 text-xs font-medium text-slate-600 whitespace-nowrap">
                        <div className="flex flex-col gap-0.5">
                          <span>{placedAtLabel || '—'}</span>
                          {!isCancelled && order.delivered_at && (
                            <span className="text-[10px] text-slate-400">
                              Delivered {formatDateTime(order.delivered_at)}
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {data && data.nextPage !== null && onLoadMore && (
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
