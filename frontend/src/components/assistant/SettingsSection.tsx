import type { ReactNode } from 'react';

/** One titled card on the /assistant/settings page. */
export function SettingsSection({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="bg-surface-secondary rounded-lg border border-border-default p-4 flex flex-col gap-3 min-w-0">
      <div>
        <h2 className="text-sm font-semibold text-text-primary">{title}</h2>
        {hint && <p className="text-xs text-text-muted mt-0.5">{hint}</p>}
      </div>
      {children}
    </section>
  );
}
