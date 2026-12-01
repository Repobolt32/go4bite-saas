export default function HomeLoading() {
  return (
    <div className="min-h-screen bg-store-bg customer-type" aria-busy="true" aria-label="Loading menu">
      <div className="customer-header-offset max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-8">
        {/* Hero banner skeleton */}
        <div className="h-48 sm:h-64 rounded-3xl bg-slate-200/80 animate-pulse" />

        {/* Category pill row skeleton */}
        <div className="flex gap-3 overflow-hidden py-2">
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <div key={i} className="h-10 w-24 rounded-full bg-slate-200/70 shrink-0 animate-pulse" />
          ))}
        </div>

        {/* Menu items grid skeleton */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <div key={i} className="h-36 rounded-2xl bg-white border border-slate-100 p-4 flex gap-4 animate-pulse">
              <div className="flex-1 space-y-2">
                <div className="h-4 w-3/4 rounded bg-slate-200" />
                <div className="h-3 w-1/2 rounded bg-slate-100" />
                <div className="h-4 w-1/4 rounded bg-slate-200 mt-4" />
              </div>
              <div className="w-24 h-24 rounded-xl bg-slate-200 shrink-0" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

