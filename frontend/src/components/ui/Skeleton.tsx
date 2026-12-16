interface SkeletonProps {
  className?: string;
  lines?: number;
}

// Mirrors docs/ui_design_guide.md §Loading States (skeleton).
const lineWidths = ['w-3/4', 'w-1/2', 'w-5/6'];

export function Skeleton({ className, lines }: SkeletonProps) {
  if (lines && lines > 0) {
    return (
      <div className="animate-pulse space-y-3">
        {Array.from({ length: lines }).map((_, i) => (
          <div
            key={i}
            className={`h-4 bg-surface-tertiary rounded ${lineWidths[i % lineWidths.length]}`}
          />
        ))}
      </div>
    );
  }
  return <div className={`animate-pulse bg-surface-tertiary rounded ${className ?? 'h-4 w-full'}`} />;
}
