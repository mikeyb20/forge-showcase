import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { bookLanguages, formatBytes, librarySearchBooks, type LibraryBook, type LibraryLanguage } from '@forge/sdk';
import { BookGrid } from './BookGrid.tsx';
import { Chip } from './Chip.tsx';
import { LibrarySearchBox } from './LibrarySearchBox.tsx';
import { SearchResults } from './SearchResults.tsx';
import { defaultLanguage, languagesOf } from './useLibraryCatalog.ts';

function categoryLabel(c: string): string {
  return c.charAt(0).toUpperCase() + c.slice(1).replace(/[_-]+/g, ' ');
}

/** `/library`: the books (AC-256) and the library-wide search (AC-257). */
export function LibraryHome({ books, languages }: { books: LibraryBook[]; languages: LibraryLanguage[] }) {
  const [params, setParams] = useSearchParams();
  const [category, setCategory] = useState<string | null>(null);
  const langs = useMemo(() => languagesOf(books, languages), [books, languages]);
  const pattern = params.get('q')?.trim() ?? '';
  const lang = params.get('lang') || defaultLanguage(langs);
  const langLabel = langs.find((l) => l.code === lang)?.label ?? lang;
  // Fix list 35: search the books that hold only this language; a multi-language book is
  // searched from its own page (kiwix-serve refuses mixed-language searches, D-78).
  const searchBooks = useMemo(() => librarySearchBooks(books, lang), [books, lang]);
  const inLang = searchBooks.length;
  const multiLeftOut = books.filter((b) => {
    const l = bookLanguages(b);
    return l.length > 1 && l.includes(lang) && !searchBooks.includes(b.name);
  });

  const categories = useMemo(
    () => [...new Set(books.map((b) => b.category).filter((c): c is string => !!c))].sort(),
    [books],
  );
  const sorted = useMemo(() => [...books].sort((a, b) => a.title.localeCompare(b.title)), [books]);
  const shown = category ? sorted.filter((b) => b.category === category) : sorted;
  const total = books.every((b) => b.sizeBytes != null)
    ? books.reduce((s, b) => s + (b.sizeBytes ?? 0), 0)
    : null;

  function update(next: { q?: string; lang?: string }) {
    const p = new URLSearchParams(params);
    if (next.q !== undefined) {
      if (next.q) p.set('q', next.q);
      else p.delete('q');
    }
    if (next.lang !== undefined) p.set('lang', next.lang);
    setParams(p);
  }

  const multiLang = langs.length > 1;
  return (
    <div className="p-4 md:p-6 max-w-6xl mx-auto">
      <div className="flex flex-col sm:flex-row gap-2 sm:items-center">
        <LibrarySearchBox
          key={pattern}
          initial={pattern}
          placeholder={multiLang ? `Search all ${inLang} ${langLabel} books` : `Search all ${books.length} books`}
          onSearch={(q) => update({ q })}
        />
        {multiLang && (
          <label className="flex items-center gap-2 text-sm text-text-secondary">
            <span className="sr-only sm:not-sr-only">Language</span>
            <select
              aria-label="Language"
              value={lang}
              onChange={(e) => update({ lang: e.target.value })}
              className="rounded-lg bg-surface-secondary border border-border-default px-3 py-2.5 text-text-primary
                         focus:outline-none focus:border-border-focus"
            >
              {langs.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.label} ({l.count})
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {pattern ? (
        <>
          <div className="mt-3 flex items-center gap-2">
            <button type="button" onClick={() => update({ q: '' })} className="text-sm text-accent hover:underline">
              Back to all books
            </button>
          </div>
          {searchBooks.length === 1 ? (
            <SearchResults pattern={pattern} book={searchBooks[0]} lang={lang} booksSearched={1} />
          ) : (
            <SearchResults pattern={pattern} books={searchBooks} lang={lang} booksSearched={inLang} />
          )}
          {multiLeftOut.length > 0 && (
            <p className="mt-3 text-xs text-text-muted">
              Not in this search (they hold several languages, so open the book to search it):{' '}
              {multiLeftOut.map((b, i) => (
                <span key={b.name}>
                  {i > 0 && ', '}
                  <Link to={`/library/book/${encodeURIComponent(b.name)}?${new URLSearchParams({ q: pattern })}`} className="text-accent hover:underline">
                    {b.title}
                  </Link>
                </span>
              ))}
            </p>
          )}
        </>
      ) : (
        <>
          {categories.length > 0 && (
            <div className="mt-4 flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Category">
              <Chip on={category === null} onClick={() => setCategory(null)}>All</Chip>
              {categories.map((c) => (
                <Chip key={c} on={category === c} onClick={() => setCategory(c)}>
                  {categoryLabel(c)}
                </Chip>
              ))}
            </div>
          )}
          <p className="mt-3 mb-3 text-sm text-text-muted">
            {books.length} {books.length === 1 ? 'book' : 'books'}
            {total != null && ` · ${formatBytes(total)}`}
            {category && ` · ${shown.length} in ${categoryLabel(category)}`}
            {' · works with the internet down'}
          </p>
          {books.length === 0 ? (
            <p className="text-sm text-text-secondary">The library has no books yet.</p>
          ) : (
            <BookGrid books={shown} />
          )}
        </>
      )}
    </div>
  );
}
