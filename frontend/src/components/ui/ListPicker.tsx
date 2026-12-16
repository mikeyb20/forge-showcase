import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

/** Marks a row the arrow keys move between. Put it on each pickable button. */
export const PICKER_ITEM = { 'data-picker-item': '' } as const;
/** Marks the search box that gets focus when the picker opens. */
export const PICKER_SEARCH = { 'data-picker-search': '' } as const;

interface ListPickerProps {
  /** Text on the button: what is open now. */
  label: string;
  /** Accessible name of the button, e.g. "Pick a report". */
  ariaLabel: string;
  /** The drop-down's content. `close` shuts it (call it after a pick). */
  children: (close: () => void) => ReactNode;
  /** Test id on the drop-down panel. */
  panelTestId?: string;
  className?: string;
}

/**
 * A button that opens a list as a drop-down above the page (fix list 22, layout C): used for
 * Notes → Reports and the saved Assistant chats instead of a side column. Escape or a click
 * outside closes it and focus goes back to the button; ArrowDown/ArrowUp move between rows
 * marked with PICKER_ITEM, starting from the search box (PICKER_SEARCH) if there is one.
 * Dialogs opened from inside (delete confirm) count as inside.
 */
export function ListPicker({ label, ariaLabel, children, panelTestId, className = '' }: ListPickerProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const buttonId = useId();

  // Found by id, not a ref, so `close` can be handed to the render function.
  const close = useCallback(() => {
    setOpen(false);
    document.getElementById(buttonId)?.focus();
  }, [buttonId]);

  // A click outside closes it.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  // On open: focus the search box, else the current row, else the first row.
  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    if (!panel) return;
    const target =
      panel.querySelector<HTMLElement>('[data-picker-search]') ??
      panel.querySelector<HTMLElement>('[data-picker-item][aria-current="page"]') ??
      panel.querySelector<HTMLElement>('[data-picker-item]');
    target?.focus();
  }, [open]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented) return;
    // A confirm dialog inside the picker handles its own keys.
    if ((e.target as HTMLElement).closest('[aria-modal="true"]')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = Array.from(panelRef.current?.querySelectorAll<HTMLElement>('[data-picker-item]') ?? []);
    if (items.length === 0) return;
    e.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === 'ArrowDown'
        ? items[at < 0 ? 0 : Math.min(at + 1, items.length - 1)]
        : at <= 0
          ? (panelRef.current?.querySelector<HTMLElement>('[data-picker-search]') ?? items[0])
          : items[at - 1];
    next?.focus();
  };

  return (
    // Below 640 px the panel spans the parent row (give that row `relative`) so it never runs
    // off a phone screen; wider, it hangs under the button.
    <div ref={rootRef} className={`sm:relative min-w-0 ${className}`}>
      <button
        id={buttonId}
        type="button"
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title={label}
        className={`flex items-center gap-1.5 max-w-full min-w-0 px-3 py-1.5 rounded-md border text-sm
                    text-text-primary bg-surface-secondary transition-colors
                    ${open ? 'border-accent' : 'border-border-default hover:border-accent'}`}
      >
        <span className="truncate">{label}</span>
        <ChevronDown className={`w-4 h-4 shrink-0 text-text-muted transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>
      {open && (
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-label={ariaLabel}
          data-testid={panelTestId}
          onKeyDown={onKeyDown}
          className="absolute left-0 right-0 sm:right-auto top-full mt-1 z-30 flex flex-col sm:w-[min(24rem,calc(100vw-2rem))] max-h-[70vh]
                     rounded-lg border border-border-default bg-surface-elevated shadow-lg overflow-hidden"
        >
          {children(close)}
        </div>
      )}
    </div>
  );
}
