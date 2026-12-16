import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { libraryReaderRoute, type LibraryBook } from '@forge/sdk';
import { BookOpen, ChevronLeft } from 'lucide-react';
import { BookIcon } from './BookGrid.tsx';
import { bookDetail } from './useLibraryCatalog.ts';
import { Chip } from './Chip.tsx';
import { LibrarySearchBox } from './LibrarySearchBox.tsx';
import { SearchResults } from './SearchResults.tsx';

/** `/library/book/NAME`: one book, "Open book", and search limited to it (AC-257). */
export function LibraryBookView({ book, firstLanguage }: { book: LibraryBook | undefined; firstLanguage: string }) {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const pattern = params.get('q')?.trim() ?? '';

  if (!book) {
    return (
      <div className="p-6 max-w-3xl mx-auto">
        <p role="alert" className="text-text-secondary">This book is not in the library.</p>
        <Link to="/library" className="text-accent hover:underline text-sm">Back to all books</Link>
      </div>
    );
  }
  const detail = bookDetail(book);
  const lang = book.language.split(',')[0]?.trim() || firstLanguage;

  return (
    <div className="p-4 md:p-6 max-w-4xl mx-auto">
      <Link to="/library" className="inline-flex items-center gap-1 text-sm text-text-secondary hover:text-text-primary mb-3">
        <ChevronLeft className="w-4 h-4" aria-hidden="true" /> Books
      </Link>
      <div className="flex gap-4 items-start">
        <BookIcon book={book} size="lg" />
        <div className="min-w-0 flex-1">
          <h2 className="text-xl font-semibold text-text-primary">{book.title}</h2>
          {book.summary && <p className="text-sm text-text-secondary">{book.summary}</p>}
          {detail && <p className="text-xs text-text-muted mt-1">{detail}</p>}
        </div>
        <Link
          to={libraryReaderRoute({ book: book.name, path: '' })}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-accent hover:bg-accent-hover text-on-accent font-medium flex-shrink-0"
        >
          <BookOpen className="w-4 h-4" aria-hidden="true" /> Open book
        </Link>
      </div>
      <div className="mt-5 flex flex-col sm:flex-row gap-2 sm:items-center">
        <LibrarySearchBox
          key={pattern}
          initial={pattern}
          placeholder="Search this book"
          suggestBook={book.name}
          onSearch={(q) => setParams(q ? { q } : {})}
          onOpenSuggestion={(path) => navigate(libraryReaderRoute({ book: book.name, path }))}
        />
        <div className="flex gap-2" role="group" aria-label="Search in">
          <Chip on={false} onClick={() => navigate(`/library?${new URLSearchParams({ ...(pattern ? { q: pattern } : {}), lang })}`)}>
            All books
          </Chip>
          <Chip on onClick={() => {}}>This book</Chip>
        </div>
      </div>
      {pattern && <SearchResults pattern={pattern} book={book.name} lang={lang} booksSearched={1} />}
    </div>
  );
}
