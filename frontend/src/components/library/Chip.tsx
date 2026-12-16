import type { ReactNode } from 'react';

/** A pill toggle (category filter, search scope, page colours). Theme tokens only. */
export function Chip({
  on,
  onClick,
  children,
  label,
}: {
  on: boolean;
  onClick: () => void;
  children: ReactNode;
  label?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={label}
      onClick={onClick}
      className={`flex-shrink-0 whitespace-nowrap px-3 py-1.5 rounded-full text-sm border transition-colors ${
        on
          ? 'bg-accent text-on-accent border-accent font-medium'
          : 'bg-surface-primary text-text-secondary border-border-default hover:text-text-primary hover:bg-surface-tertiary'
      }`}
    >
      {children}
    </button>
  );
}
