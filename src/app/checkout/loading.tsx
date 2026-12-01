export default function CheckoutLoading() {
  return (
    <div className="min-h-screen bg-store-bg customer-type" aria-busy="true" aria-label="Loading checkout">
      <div className="customer-header-offset max-w-3xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        <div className="h-8 w-40 rounded-xl bg-slate-200/80 animate-pulse" />

        {/* Delivery / Address Card */}
        <div className="rounded-2xl bg-white border border-slate-100 p-6 space-y-4 animate-pulse">
          <div className="h-5 w-32 rounded bg-slate-200" />
          <div className="h-10 w-full rounded-xl bg-slate-100" />
          <div className="h-10 w-full rounded-xl bg-slate-100" />
        </div>

        {/* Order Items Card */}
        <div className="rounded-2xl bg-white border border-slate-100 p-6 space-y-4 animate-pulse">
          <div className="h-5 w-28 rounded bg-slate-200" />
          <div className="h-12 w-full rounded-xl bg-slate-100" />
          <div className="h-12 w-full rounded-xl bg-slate-100" />
        </div>

        {/* Bill Summary */}
        <div className="rounded-2xl bg-white border border-slate-100 p-6 space-y-3 animate-pulse">
          <div className="flex justify-between">
            <div className="h-4 w-20 rounded bg-slate-200" />
            <div className="h-4 w-16 rounded bg-slate-200" />
          </div>
          <div className="flex justify-between">
            <div className="h-4 w-24 rounded bg-slate-200" />
            <div className="h-4 w-12 rounded bg-slate-200" />
          </div>
          <div className="border-t border-slate-100 pt-3 flex justify-between">
            <div className="h-5 w-20 rounded bg-slate-300" />
            <div className="h-5 w-20 rounded bg-slate-300" />
          </div>
        </div>
      </div>
    </div>
  );
}

