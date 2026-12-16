import { Link } from 'react-router-dom';
import type { LibraryBook } from '@forge/sdk';
import { BookOpen } from 'lucide-react';
import { bookDetail } from './useLibraryCatalog.ts';

export function BookIcon({ book, size = 'md' }: { book: LibraryBook; size?: 'md' | 'lg' }) {
  const box = size === 'lg' ? 'w-14 h-14' : 'w-12 h-12';
  return book.iconUrl ? (
    <img src={book.iconUrl} alt="" className={`${box} rounded-lg flex-shrink-0 object-cover`} loading="lazy" />
  ) : (
    <span className={`${box} rounded-lg flex-shrink-0 bg-accent-muted text-accent flex items-center justify-center`}>
      <BookOpen className="w-6 h-6" aria-hidden="true" />
    </span>
  );
}

/** AC-256: every book as a card; picking one opens its book page. */
export function BookGrid({ books }: { books: LibraryBook[] }) {
  return (
    <ul className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3" aria-label="Books">
      {books.map((b) => {
        const detail = bookDetail(b);
        return (
          <li key={b.id}>
            <Link
              to={`/library/book/${encodeURIComponent(b.name)}`}
              className="flex gap-3 h-full p-4 rounded-xl bg-surface-secondary border border-border-default
                         hover:border-accent hover:bg-surface-tertiary transition-colors"
            >
              <BookIcon book={b} />
              <span className="min-w-0">
                <span className="block font-semibold text-text-primary">{b.title}</span>
                {b.summary && <span className="block text-sm text-text-secondary">{b.summary}</span>}
                {detail && <span className="block text-xs text-text-muted mt-1">{detail}</span>}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
