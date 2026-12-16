import { useEffect, useId, useRef } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { useDropdown } from '../../hooks/useDropdown.ts';

export interface OverflowMenuItem {
  label: string;
  icon?: React.ReactNode;
  onSelect: () => void;
  /** Red text, for Delete and the like. */
  danger?: boolean;
  disabled?: boolean;
  /** Leave the item out (handy for owner-only actions). */
  hidden?: boolean;
}

interface OverflowMenuProps {
  items: OverflowMenuItem[];
  /** Accessible name of the ⋯ button, e.g. "Note actions". */
  label?: string;
  /** Which edge the menu lines up with. */
  align?: 'left' | 'right';
  /** Replace the ⋯ icon (e.g. a vertical one inside a tile). */
  icon?: React.ReactNode;
  className?: string;
}

/**
 * The ⋯ menu (fix item 53): secondary and destructive actions (Delete, Archive, Rename, Move…)
 * live here instead of as buttons on the page. Closes on outside click, Escape, or after a choice.
 * Clicks don't bubble, so it is safe inside a link or a clickable row.
 */
export function OverflowMenu({
  items,
  label = 'More actions',
  align = 'right',
  icon,
  className,
}: OverflowMenuProps) {
  const { isOpen, toggle, close, ref } = useDropdown();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const visible = items.filter((i) => !i.hidden);

  // Focus the first item when the menu opens; give focus back to the button when it closes.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (isOpen) {
      menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not([disabled])')?.focus();
    } else if (wasOpen.current) {
      buttonRef.current?.focus();
    }
    wasOpen.current = isOpen;
  }, [isOpen]);

  if (visible.length === 0) return null;

  const onMenuKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    const nodes = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])') ?? [],
    );
    if (nodes.length === 0) return;
    const at = nodes.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      e.key === 'Home' ? 0
      : e.key === 'End' ? nodes.length - 1
      : e.key === 'ArrowDown' ? (at + 1) % nodes.length
      : (at - 1 + nodes.length) % nodes.length;
    nodes[next].focus();
  };

  return (
    <div className={['relative', className ?? ''].filter(Boolean).join(' ')} ref={ref}>
      <button
        ref={buttonRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          toggle();
        }}
        className="p-2 rounded-md text-text-muted hover:text-text-primary hover:bg-surface-tertiary transition-colors"
      >
        {icon ?? <MoreHorizontal size={16} aria-hidden="true" />}
      </button>
      {isOpen && (
        <div
          id={menuId}
          ref={menuRef}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKey}
          className={[
            'absolute top-full mt-1 z-50 min-w-[160px] py-1',
            'bg-surface-elevated border border-border-default rounded-md shadow-lg',
            align === 'right' ? 'right-0' : 'left-0',
          ].join(' ')}
        >
          {visible.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                close();
                item.onSelect();
              }}
              className={[
                'flex items-center gap-2 w-full px-3 py-2 text-sm text-left',
                'hover:bg-surface-tertiary focus:bg-surface-tertiary focus:outline-none',
                'disabled:opacity-50 disabled:cursor-not-allowed',
                item.danger ? 'text-error' : 'text-text-primary',
              ].join(' ')}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
