import { useEffect, useId, useState, type FormEvent } from 'react';
import { Search } from 'lucide-react';
import { libraryApi, type LibrarySuggestion } from '@forge/sdk';

interface Props {
  initial: string;
  placeholder: string;
  onSearch: (pattern: string) => void;
  /** Book to suggest titles from while typing (book page only). */
  suggestBook?: string;
  onOpenSuggestion?: (path: string) => void;
}

/**
 * The search box. On a book page it suggests titles while typing (AC-257). Give it a `key`
 * of the current search so it resets when the address changes.
 */
export function LibrarySearchBox({ initial, placeholder, onSearch, suggestBook, onOpenSuggestion }: Props) {
  const [value, setValue] = useState(initial);
  const [suggestions, setSuggestions] = useState<LibrarySuggestion[]>([]);
  const [open, setOpen] = useState(false);
  const listId = useId();

  const term = value.trim();
  const wantSuggestions = !!suggestBook && open && term.length >= 2;

  useEffect(() => {
    if (!suggestBook || !wantSuggestions) return;
    let live = true;
    const t = setTimeout(() => {
      libraryApi.suggest(suggestBook, term).then((s) => {
        if (live) setSuggestions(s);
      });
    }, 150);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [term, suggestBook, wantSuggestions]);

  function submit(e: FormEvent) {
    e.preventDefault();
    const p = value.trim();
    setOpen(false);
    if (p) onSearch(p);
  }

  function pick(s: LibrarySuggestion) {
    setOpen(false);
    if (s.kind === 'article' && s.path && onOpenSuggestion) onOpenSuggestion(s.path);
    else {
      setValue(s.term);
      onSearch(s.term);
    }
  }

  const showList = wantSuggestions && suggestions.length > 0;
  return (
    <form role="search" onSubmit={submit} className="relative flex-1 min-w-0">
      <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" aria-hidden="true" />
      <input
        type="search"
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          setOpen(true);
        }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false);
        }}
        placeholder={placeholder}
        aria-label={placeholder}
        aria-autocomplete={suggestBook ? 'list' : undefined}
        aria-controls={showList ? listId : undefined}
        aria-expanded={suggestBook ? showList : undefined}
        role={suggestBook ? 'combobox' : undefined}
        className="w-full rounded-lg bg-surface-secondary border border-border-default pl-9 pr-3 py-2.5
                   text-text-primary placeholder:text-text-muted focus:outline-none focus:border-border-focus"
      />
      {showList && (
        <ul
          id={listId}
          role="listbox"
          aria-label="Suggestions"
          className="absolute z-20 left-0 right-0 mt-1 rounded-lg bg-surface-elevated border border-border-default shadow-lg overflow-hidden"
        >
          {suggestions.map((s) => (
            <li key={`${s.kind}:${s.path ?? s.term}`} role="option" aria-selected={false}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(s)}
                className={`w-full text-left px-3 py-2 text-sm hover:bg-surface-tertiary ${
                  s.kind === 'article' ? 'text-text-primary' : 'text-text-secondary italic'
                }`}
              >
                {s.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}
