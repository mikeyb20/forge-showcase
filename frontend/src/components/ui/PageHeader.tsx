interface PageHeaderProps {
  title: React.ReactNode;
  /** One line saying what the page is for (admin pages always have one). */
  purpose?: React.ReactNode;
  /** Buttons on the right: at most one `primary`, the rest `tonal` (fix item 52). */
  actions?: React.ReactNode;
  /** Small text beside the title, e.g. a count. */
  meta?: React.ReactNode;
  /** Heading level; pages use h1, sections inside a page (Settings tabs) use h2. */
  level?: 1 | 2;
  className?: string;
}

/**
 * The top of a page (fix item 53): title, optional one-line purpose, actions on the right. On a
 * phone the actions wrap under the title. No box around it.
 */
export function PageHeader({ title, purpose, actions, meta, level = 1, className }: PageHeaderProps) {
  const Heading = level === 1 ? 'h1' : 'h2';
  return (
    <header
      className={['flex flex-wrap items-start justify-between gap-x-4 gap-y-2 mb-4', className ?? '']
        .filter(Boolean)
        .join(' ')}
    >
      <div className="min-w-0">
        <div className="flex items-baseline gap-2">
          <Heading className="text-xl font-semibold text-text-primary truncate">{title}</Heading>
          {meta && <span className="text-sm text-text-muted whitespace-nowrap">{meta}</span>}
        </div>
        {purpose && <p className="mt-0.5 text-sm text-text-secondary">{purpose}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
    </header>
  );
}
