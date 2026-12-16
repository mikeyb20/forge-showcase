import { useEffect, useState } from 'react';
import { libraryApi, LibraryError, type LibraryBook, type LibraryLanguage } from '@forge/sdk';

export type CatalogState =
  | { status: 'loading' }
  | { status: 'ready'; books: LibraryBook[]; languages: LibraryLanguage[] }
  /** AC-262: kiwix-serve isn't at /kiwix/. `oldPath`: it still answers at /library/. */
  | { status: 'not-set-up'; oldPath: boolean };

/** The book list and languages, loaded once per Library visit. */
export function useLibraryCatalog(): CatalogState {
  const [state, setState] = useState<CatalogState>({ status: 'loading' });
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const books = await libraryApi.books();
        // Languages are only needed for the picker; a failure there isn't fatal.
        const languages = await libraryApi.languages().catch(() => [] as LibraryLanguage[]);
        if (live) setState({ status: 'ready', books, languages });
      } catch (e) {
        if (!(e instanceof LibraryError)) throw e;
        const oldPath = await libraryApi.onOldPath();
        if (live) setState({ status: 'not-set-up', oldPath });
      }
    })().catch(() => {
      if (live) setState({ status: 'not-set-up', oldPath: false });
    });
    return () => {
      live = false;
    };
  }, []);
  return state;
}

// Shared with the phone's Library screens (M-45).
export {
  libraryBookDetail as bookDetail,
  defaultLibraryLanguage as defaultLanguage,
  libraryLanguagesOf as languagesOf,
} from '@forge/sdk';
