import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  libraryApi,
  libraryReaderRoute,
  LibraryError,
  type LibrarySearchResult,
} from '@forge/sdk';
import { Button } from '../ui/Button.tsx';
import { Spinner } from '../common/Spinner.tsx';

interface Props {
  pattern: string;
  /** One-book search; otherwise `books` (same-language books, fix list 35), else all books in `lang` (D-78). */
  book?: string;
  books?: readonly string[];
  lang: string;
  /** How many books the search covers, for the count line. */
  booksSearched: number;
}

type State =
  | { status: 'loading' }
  | { status: 'error'; reason: string }
  | { status: 'ready'; total: number; results: LibrarySearchResult[]; more: boolean; titlesOnly: boolean };

/** AC-257: title, book name and snippet, 25 per page with "More results". */
export function SearchResults({ pattern, book, books, lang, booksSearched }: Props) {
  const [state, setState] = useState<State>({ status: 'loading' });
  const [loadingMore, setLoadingMore] = useState(false);

  const fail = (e: unknown): State => ({
    status: 'error',
    reason: e instanceof LibraryError ? e.message : 'The library did not answer.',
  });

  // A new array each render would re-run the search; key on the names instead.
  const booksKey = books?.join(',') ?? '';
  useEffect(() => {
    let live = true;
    const list = booksKey ? booksKey.split(',') : undefined;
    setState({ status: 'loading' });
    libraryApi
      .search({ pattern, book, books: list, lang })
      .then((p) => {
        if (live) {
          setState({
            status: 'ready',
            total: p.total,
            results: p.results,
            more: !p.titlesOnly && p.results.length < p.total && p.results.length > 0,
            titlesOnly: !!p.titlesOnly,
          });
        }
      })
      .catch((e) => {
        if (live) setState(fail(e));
      });
    return () => {
      live = false;
    };
  }, [pattern, book, booksKey, lang]);

  const loadMore = useCallback(async () => {
    if (state.status !== 'ready') return;
    setLoadingMore(true);
    try {
      const p = await libraryApi.search({ pattern, book, books: booksKey ? booksKey.split(',') : undefined, lang, offset: state.results.length });
      const results = [...state.results, ...p.results];
      setState({ status: 'ready', total: p.total, results, more: p.results.length > 0 && results.length < p.total, titlesOnly: state.titlesOnly });
    } catch (e) {
      setState(fail(e));
    } finally {
      setLoadingMore(false);
    }
  }, [state, pattern, book, booksKey, lang]);

  if (state.status === 'loading') {
    return <div className="py-8 flex justify-center"><Spinner /></div>;
  }
  if (state.status === 'error') {
    return (
      <p role="alert" className="mt-4 rounded-lg border border-error/30 bg-error/10 px-4 py-3 text-sm text-text-primary">
        The library could not run this search: {state.reason}
      </p>
    );
  }
  const scope = book ? 'this book' : `${booksSearched} ${booksSearched === 1 ? 'book' : 'books'}`;
  return (
    <section aria-label="Search results" className="mt-4">
      <p className="text-sm text-text-muted mb-2">
        {state.total === 0
          ? `No results in ${scope}.`
          : `About ${state.total.toLocaleString()} ${state.total === 1 ? 'result' : 'results'} in ${scope}`}
      </p>
      {state.titlesOnly && (
        <p className="text-sm text-text-muted mb-2">
          This book holds several languages, so the library can only match article titles here.
        </p>
      )}
      <ol className="divide-y divide-border-default">
        {state.results.map((r) => (
          <li key={`${r.book}/${r.path}`} className="py-3">
            <Link
              to={libraryReaderRoute({ book: r.book, path: r.path })}
              className="text-base font-semibold text-accent hover:underline"
            >
              {r.title}
            </Link>
            {r.bookTitle && <div className="text-xs text-text-muted">{r.bookTitle}</div>}
            {r.snippet.length > 0 && (
              <p className="text-sm text-text-secondary mt-1">
                {r.snippet.map((p, i) => (p.hit ? <mark key={i} className="bg-transparent text-text-primary font-semibold">{p.text}</mark> : <span key={i}>{p.text}</span>))}
              </p>
            )}
          </li>
        ))}
      </ol>
      {state.more && (
        <Button variant="secondary" className="mt-3" onClick={loadMore} loading={loadingMore}>
          More results
        </Button>
      )}
    </section>
  );
}
