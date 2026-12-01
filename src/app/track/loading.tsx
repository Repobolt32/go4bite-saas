export default function TrackLoading() {
  return (
    <div className="min-h-screen bg-slate-900 text-white" aria-busy="true" aria-label="Loading tracking">
      <div className="customer-header-offset max-w-xl mx-auto px-4 py-8 space-y-6">
        <div className="h-8 w-44 rounded-xl bg-slate-800 animate-pulse" />
        <div className="h-4 w-64 rounded bg-slate-800/80 animate-pulse" />

        <div className="rounded-2xl bg-slate-800/60 border border-slate-700/50 p-6 space-y-4 animate-pulse">
          <div className="h-12 w-full rounded-xl bg-slate-700/50" />
          <div className="h-10 w-full rounded-xl bg-slate-700/40" />
        </div>
      </div>
    </div>
  );
}

