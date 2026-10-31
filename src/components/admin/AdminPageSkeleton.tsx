export default function AdminPageSkeleton() {
  return (
    <div className="space-y-8" aria-busy="true" aria-label="Loading page">
      <div className="space-y-3">
        <div className="h-9 w-64 rounded-xl bg-slate-200/70 animate-pulse" />
        <div className="h-4 w-80 rounded bg-slate-200/60 animate-pulse" />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
        {[1, 2, 3, 4, 5, 6].map((i) => (
          <div key={i} className="h-44 rounded-[2rem] bg-white border border-slate-100 animate-pulse" />
        ))}
      </div>
    </div>
  );
}
