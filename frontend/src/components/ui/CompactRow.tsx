import { Link } from 'react-router-dom';
import { formatDateTime, formatRelative } from '../../utils/formatDate.ts';

export type CompactRowSize = 'compact' | 'regular';

export interface CompactRowProps {
  /** Icon or small cover on the left. */
  leading?: React.ReactNode;
  title: React.ReactNode;
  /** One muted line under the title (kept to one line, truncated). */
  meta?: React.ReactNode;
  /** Trailing date, shown relative ("2 h ago"); the full date (no seconds) is the tooltip. */
  date?: string | number | Date | null;
  /** Anything else on the right, inside the clickable area (badges, icons). */
  trailing?: React.ReactNode;
  /** Controls outside the clickable area, e.g. an OverflowMenu. */
  actions?: React.ReactNode;
  /** Makes the row a link. */
  to?: string;
  /** Makes the row a button (ignored when `to` is set). */
  onClick?: () => void;
  /** Marks the row as the open item (list + detail layouts). */
  selected?: boolean;
  /** compact (default) = slim list row; regular = the older, taller ListRow spacing. */
  size?: CompactRowSize;
  className?: string;
}

const SIZE = {
  compact: {
    pad: 'px-3 py-2',
    title: 'text-sm font-medium text-text-primary truncate',
    meta: 'text-xs text-text-muted truncate',
  },
  regular: {
    pad: 'px-4 py-3',
    title: 'text-text-primary truncate',
    meta: 'text-sm text-text-muted truncate',
  },
} as const;

/**
 * One line per item (fix item 53): icon or cover, title, one muted line, trailing date. The shared
 * list row for Notes, Projects, Files and the other list pages. No box of its own: put rows in a
 * list or a Card with `divide-y`, never a card per row.
 */
export function CompactRow({
  leading,
  title,
  meta,
  date,
  trailing,
  actions,
  to,
  onClick,
  selected,
  size = 'compact',
  className,
}: CompactRowProps) {
  const s = SIZE[size];
  const when = date !== undefined && date !== null ? formatRelative(date) : '';
  const inner = (
    <>
      {leading}
      <div className={size === 'compact' ? 'min-w-0 flex-1' : 'min-w-0'}>
        <div className={s.title}>{title}</div>
        {meta && <div className={s.meta}>{meta}</div>}
      </div>
      {(when || trailing) && (
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {trailing}
          {when && (
            <time
              className="text-xs text-text-muted whitespace-nowrap"
              dateTime={new Date(date as string | number | Date).toISOString()}
              title={formatDateTime(date)}
            >
              {when}
            </time>
          )}
        </div>
      )}
    </>
  );

  const hover = 'hover:bg-surface-tertiary transition-colors';
  const selectedCls = selected ? 'bg-accent-muted' : '';
  const rowCls = (extra: string) =>
    ['flex items-center gap-3', s.pad, extra, selectedCls, actions ? '' : className ?? '']
      .filter(Boolean)
      .join(' ');

  let body: React.ReactNode;
  if (to) {
    body = (
      <Link to={to} className={rowCls(`min-w-0 flex-1 ${hover}`)} aria-current={selected ? 'page' : undefined}>
        {inner}
      </Link>
    );
  } else if (onClick) {
    body = (
      <button
        type="button"
        onClick={onClick}
        className={rowCls(`w-full text-left ${hover}`)}
        aria-current={selected ? 'true' : undefined}
      >
        {inner}
      </button>
    );
  } else {
    body = <div className={rowCls('')}>{inner}</div>;
  }

  if (!actions) return body;
  return (
    <div className={['flex items-center', className ?? ''].filter(Boolean).join(' ')}>
      <div className="min-w-0 flex-1">{body}</div>
      <div className="shrink-0 pr-1">{actions}</div>
    </div>
  );
}
