interface SpinnerProps {
  fullScreen?: boolean;
  size?: 'sm' | 'md' | 'lg';
}

// Three dots pulsing in turn, after the three copper nodes on the brand hat's band.
const dotClasses = {
  sm: 'w-1 h-1',
  md: 'w-1.5 h-1.5',
  lg: 'w-2 h-2',
} as const;

const DOT_DELAYS_MS = [0, 150, 300] as const;

export function Spinner({ fullScreen, size = 'md' }: SpinnerProps) {
  const spinner = (
    <div className="inline-flex items-center gap-1" role="status" aria-label="Loading">
      {DOT_DELAYS_MS.map((delay) => (
        <span
          key={delay}
          className={`${dotClasses[size]} rounded-full bg-accent animate-pulse`}
          style={{ animationDelay: `${delay}ms` }}
        />
      ))}
    </div>
  );

  if (fullScreen) {
    return (
      <div className="min-h-screen bg-surface-primary flex items-center justify-center">
        {spinner}
      </div>
    );
  }

  return spinner;
}
