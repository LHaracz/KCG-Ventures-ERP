/**
 * Loading placeholders sized like the real layout so nothing jumps. The
 * pulse is off when the person prefers reduced motion (motion-safe). The
 * region is aria-busy and says "Loading" to screen readers.
 */
const block = "rounded bg-surface-strong motion-safe:animate-pulse";

export function SkeletonBlock({ className = "" }: { className?: string }) {
  return <span aria-hidden="true" className={`block ${block} ${className}`} data-testid="skeleton-block" />;
}

export function Skeleton({
  variant = "table",
  rows = 6,
  columns = 5,
  cards = 3,
  label = "Loading",
  className = "",
}: {
  variant?: "table" | "card" | "detail";
  rows?: number;
  columns?: number;
  cards?: number;
  label?: string;
  className?: string;
}) {
  return (
    <div role="status" aria-busy="true" aria-live="polite" className={className} data-testid="skeleton" data-variant={variant}>
      <span className="sr-only">{label}</span>
      {variant === "table" ? (
        <div className="overflow-hidden rounded-md border border-line bg-surface">
          <div className="flex gap-4 border-b border-line bg-surface-muted px-3 py-2.5">
            {Array.from({ length: columns }, (_, i) => (
              <SkeletonBlock key={i} className="h-3 flex-1" />
            ))}
          </div>
          {Array.from({ length: rows }, (_, r) => (
            <div key={r} className="flex gap-4 border-b border-line px-3 py-3 last:border-b-0">
              {Array.from({ length: columns }, (_, i) => (
                <SkeletonBlock key={i} className={`h-3 flex-1 ${i === 0 ? "max-w-[40%]" : ""}`} />
              ))}
            </div>
          ))}
        </div>
      ) : variant === "card" ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: cards }, (_, i) => (
            <div key={i} className="rounded-md border border-line bg-surface p-4">
              <SkeletonBlock className="h-4 w-1/2" />
              <SkeletonBlock className="mt-3 h-3 w-full" />
              <SkeletonBlock className="mt-2 h-3 w-4/5" />
            </div>
          ))}
        </div>
      ) : (
        <div className="space-y-4">
          <SkeletonBlock className="h-6 w-1/3" />
          <div className="rounded-md border border-line bg-surface p-4">
            <div className="grid gap-3 sm:grid-cols-3">
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i}>
                  <SkeletonBlock className="h-3 w-1/2" />
                  <SkeletonBlock className="mt-2 h-4 w-3/4" />
                </div>
              ))}
            </div>
          </div>
          <div className="rounded-md border border-line bg-surface p-4">
            {Array.from({ length: rows }, (_, i) => (
              <SkeletonBlock key={i} className="mb-2 h-3 w-full last:mb-0" />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
