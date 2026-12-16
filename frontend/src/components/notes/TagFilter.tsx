import { hasTag, toggleTag } from '@forge/sdk';

interface TagFilterProps {
  /** The caller's tag names. */
  known: string[];
  picked: string[];
  onChange: (picked: string[]) => void;
}

/**
 * Tag filter chips for the Notes list and Inbox (AC-11): picking several shows only
 * items with all of them. Picked tags come first so they stay in view.
 */
export function TagFilter({ known, picked, onChange }: TagFilterProps) {
  const rest = known.filter((k) => !hasTag(picked, k));
  const chips = [...picked, ...rest];
  if (chips.length === 0) return null;
  return (
    <div role="group" aria-label="Filter by tag" className="flex flex-wrap gap-1 max-h-24 overflow-y-auto">
      {chips.map((name) => {
        const on = hasTag(picked, name);
        return (
          <button
            key={name}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(toggleTag(picked, name))}
            className={`px-2 py-0.5 rounded-full text-xs border transition-colors ${
              on
                ? 'bg-accent-muted text-accent border-accent'
                : 'bg-surface-primary text-text-muted border-border-default hover:text-text-primary'
            }`}
          >
            #{name}
          </button>
        );
      })}
      {picked.length > 0 && (
        <button type="button" onClick={() => onChange([])} className="px-2 py-0.5 text-xs text-accent">
          Clear
        </button>
      )}
    </div>
  );
}
