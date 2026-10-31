export default function HomeSkeleton() {
  return (
    <div
      className="customer-type min-h-screen bg-store-bg pb-40"
      aria-busy="true"
      aria-label="Loading menu"
    >
      <div className="h-16 bg-store-ink" />
      <div className="px-6 pt-6">
        <div className="h-44 rounded-store-lg bg-white animate-pulse mb-6" />
        <div className="h-6 w-40 rounded bg-white animate-pulse mb-4" />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="bg-white rounded-store-lg h-40 animate-pulse border border-store-muted/10"
            />
          ))}
        </div>
      </div>
    </div>
  );
}
