interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  interactive?: boolean;
}

// Mirrors docs/ui_design_guide.md §Cards.
export function Card({ interactive, className, children, ...rest }: CardProps) {
  return (
    <div
      className={[
        'bg-surface-secondary rounded-lg border border-border-default p-4 shadow-sm',
        interactive ? 'hover:border-border-focus transition-colors' : '',
        className ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
      {...rest}
    >
      {children}
    </div>
  );
}
