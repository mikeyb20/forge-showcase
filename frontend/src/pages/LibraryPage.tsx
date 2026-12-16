import { useLocation } from 'react-router-dom';
import { parseReaderRoute } from '@forge/sdk';
import { AppShell } from '../components/layout/AppShell.tsx';
import { Spinner } from '../components/common/Spinner.tsx';
import { ArticleReader } from '../components/library/ArticleReader.tsx';
import { LibraryBookView } from '../components/library/LibraryBookView.tsx';
import { LibraryHome } from '../components/library/LibraryHome.tsx';
import { LibraryNotSetUp } from '../components/library/LibraryNotSetUp.tsx';
import { defaultLanguage, languagesOf, useLibraryCatalog } from '../components/library/useLibraryCatalog.ts';

/**
 * The offline library as a Forge page (F-40, D-75): books, search and the article reader,
 * inside the Forge shell. kiwix-serve at /kiwix/ is the engine; this page only talks to it.
 *   /library                 books + library-wide search (?q=&lang=)
 *   /library/book/NAME       one book + search in it (?q=)
 *   /library/read/BOOK/PATH  an article
 */
export function LibraryPage() {
  const location = useLocation();
  const catalog = useLibraryCatalog();

  let body;
  if (catalog.status === 'loading') {
    body = <div className="py-16 flex justify-center"><Spinner /></div>;
  } else if (catalog.status === 'not-set-up') {
    body = <LibraryNotSetUp oldPath={catalog.oldPath} />;
  } else {
    const { books, languages } = catalog;
    const reader = parseReaderRoute(location.pathname);
    const bookMatch = /^\/library\/book\/([^/]+)\/?$/.exec(location.pathname);
    if (reader) {
      body = (
        <ArticleReader key="reader" loc={reader} book={books.find((b) => b.name === reader.book)} books={books} />
      );
    } else if (bookMatch) {
      const name = decodeURIComponent(bookMatch[1]);
      body = (
        <LibraryBookView
          book={books.find((b) => b.name === name)}
          firstLanguage={defaultLanguage(languagesOf(books, languages))}
        />
      );
    } else {
      body = <LibraryHome books={books} languages={languages} />;
    }
  }

  return (
    <AppShell>
      <h1 className="sr-only">Library</h1>
      {body}
    </AppShell>
  );
}
