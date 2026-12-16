import type { ReactNode } from 'react';

/**
 * One card on a Settings tab (fix item 56): a title, an optional one-line hint, then the controls.
 * The tabs share it so every card has the same padding and heading.
 */
export function SettingsPanel({
  title,
  hint,
  children,
  headingId,
}: {
  title?: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
  headingId?: string;
}) {
  return (
    <section
      className="bg-surface-secondary rounded-lg border border-border-default p-6"
      aria-labelledby={title ? headingId : undefined}
    >
      {title && (
        <h3 id={headingId} className="text-lg font-medium text-text-primary mb-1">
          {title}
        </h3>
      )}
      {hint && <p className="text-sm text-text-secondary mb-4">{hint}</p>}
      {children}
    </section>
  );
}
