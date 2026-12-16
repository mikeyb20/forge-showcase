import { useEffect, useRef } from 'react';
import { X, Loader2, AlertCircle, GripVertical } from 'lucide-react';

interface WidgetWrapperProps {
  title: string;
  children: React.ReactNode;
  onRemove: () => void;
  /** Edit layout mode (fix item 60): the only time ✕, drag and resize show. */
  editing?: boolean;
  /**
   * Reports the pixel height the widget needs for its content (header and padding included), so
   * the grid can fit the widget to its content outside edit mode.
   */
  onMeasure?: (px: number) => void;
  isLoading?: boolean;
  error?: string;
}

/** Card padding (p-3 top + bottom) and the card's top + bottom border, in px. */
const BODY_PAD_PX = 24;
const BORDER_PX = 2;

export function WidgetWrapper({
  title,
  children,
  onRemove,
  editing = false,
  onMeasure,
  isLoading,
  error,
}: WidgetWrapperProps) {
  const headerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  // Outside edit mode the content box has no height of its own, so its height is what the
  // content needs; report it whenever it changes (data loads, the width changes).
  useEffect(() => {
    if (editing || !onMeasure) return;
    const el = contentRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const report = () => {
      const header = headerRef.current?.offsetHeight ?? 0;
      onMeasure(el.offsetHeight + header + BODY_PAD_PX + BORDER_PX);
    };
    const observer = new ResizeObserver(report);
    observer.observe(el);
    report();
    return () => observer.disconnect();
  }, [editing, onMeasure]);

  return (
    <div
      data-testid="widget"
      className={`bg-surface-secondary rounded-lg border h-full flex flex-col overflow-hidden ${
        editing ? 'border-dashed border-accent' : 'border-border-default'
      }`}
    >
      <div
        ref={headerRef}
        className={`flex items-center justify-between gap-1 px-3 py-2 border-b border-border-default select-none ${
          editing ? 'widget-drag-handle cursor-grab active:cursor-grabbing' : ''
        }`}
      >
        <span className="flex items-center gap-1 min-w-0 text-sm font-medium text-text-primary">
          {editing && <GripVertical className="w-3.5 h-3.5 flex-shrink-0 text-text-muted" aria-hidden="true" />}
          <span className="truncate">{title}</span>
        </span>
        {editing && (
          <button
            onClick={onRemove}
            className="p-2 -my-1 -mr-1 text-text-muted hover:text-text-primary rounded transition-colors"
            aria-label={`Remove ${title} widget`}
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>
      <div className="flex-1 min-h-0 p-3 overflow-auto">
        <div ref={contentRef} className={editing ? 'h-full' : undefined}>
          {isLoading ? (
            <div className="flex items-center justify-center h-full">
              <Loader2 className="w-6 h-6 text-text-muted animate-spin" />
            </div>
          ) : error ? (
            <div className="flex items-center gap-2 text-sm text-error">
              <AlertCircle className="w-4 h-4 flex-shrink-0" />
              <span>{error}</span>
            </div>
          ) : (
            children
          )}
        </div>
      </div>
    </div>
  );
}
