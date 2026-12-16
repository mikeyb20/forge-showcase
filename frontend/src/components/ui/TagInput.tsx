import { useId, useState } from 'react';
import { X } from 'lucide-react';
import { addTags, removeTag, suggestTags, tagInputError } from '@forge/sdk';

interface TagInputProps {
  tags: string[];
  onChange: (tags: string[]) => void;
  /** The caller's existing tag names, offered as suggestions. */
  known?: string[];
  label?: string;
  id?: string;
  disabled?: boolean;
}

/**
 * The one tag editor on the web (F-03, AC-10), for notes and projects: chips with a
 * remove button, a text box that adds on Enter or comma, and suggestions from the
 * caller's tags. Names are trimmed and compared without case (rules in the SDK).
 */
export function TagInput({ tags, onChange, known = [], label = 'Tags', id, disabled }: TagInputProps) {
  const autoId = useId();
  const inputId = id ?? `tags-${autoId}`;
  const listId = `${inputId}-suggestions`;
  const [draft, setDraft] = useState('');
  const error = draft.trim() ? tagInputError(tags, draft) : null;

  const commit = (text: string) => {
    if (!text.trim() || tagInputError(tags, text)) return;
    const next = addTags(tags, text);
    if (next.length !== tags.length) onChange(next);
    setDraft('');
  };

  return (
    <div>
      <label htmlFor={inputId} className="block text-sm font-medium text-text-secondary mb-1">
        {label}
      </label>
      <div className="flex flex-wrap items-center gap-1.5 px-2 py-1.5 bg-surface-secondary border border-border-default rounded focus-within:ring-1 focus-within:ring-accent">
        {tags.map((tag) => (
          <span
            key={tag}
            className="inline-flex items-center gap-1 bg-surface-tertiary text-text-secondary text-xs px-2 py-1 rounded"
          >
            {tag}
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChange(removeTag(tags, tag))}
              aria-label={`Remove tag ${tag}`}
              className="text-text-muted hover:text-text-primary"
            >
              <X size={12} aria-hidden="true" />
            </button>
          </span>
        ))}
        <input
          id={inputId}
          type="text"
          list={listId}
          value={draft}
          disabled={disabled}
          onChange={(e) => {
            const v = e.target.value;
            // A typed comma commits what came before it.
            if (v.includes(',')) {
              const cut = v.lastIndexOf(',');
              commit(v.slice(0, cut));
              setDraft(v.slice(cut + 1));
            } else {
              setDraft(v);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              commit(draft);
            } else if (e.key === 'Backspace' && !draft && tags.length > 0) {
              onChange(tags.slice(0, -1));
            }
          }}
          onBlur={() => commit(draft)}
          placeholder={tags.length ? '' : 'Add a tag, press Enter'}
          aria-invalid={error ? true : undefined}
          className="flex-1 min-w-[8rem] bg-transparent text-sm text-text-primary placeholder:text-text-muted focus:outline-none"
        />
        <datalist id={listId}>
          {suggestTags(known, tags, draft).map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      </div>
      {error && <p role="alert" className="mt-1 text-xs text-error">{error}</p>}
    </div>
  );
}
