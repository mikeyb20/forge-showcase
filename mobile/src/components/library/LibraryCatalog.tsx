import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { libraryApi, LibraryError, type LibraryBook, type LibraryLanguage } from '@forge/sdk';

export type LibraryCatalogState =
  | { status: 'loading' }
  | { status: 'ready'; books: LibraryBook[]; languages: LibraryLanguage[] }
  /** AC-262: kiwix-serve isn't at /kiwix/ on the server. `oldPath`: it still answers at /library/. */
  | { status: 'not-set-up'; oldPath: boolean; message: string };

interface LibraryCatalogValue {
  state: LibraryCatalogState;
  reload: () => void;
}

const LibraryCatalogContext = createContext<LibraryCatalogValue | null>(null);

/** The book list and languages, loaded once per Library visit and shared by its screens. */
export function LibraryCatalogProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<LibraryCatalogState>({ status: 'loading' });
  const [generation, setGeneration] = useState(0);
  const reload = useCallback(() => setGeneration((g) => g + 1), []);

  useEffect(() => {
    let live = true;
    setState({ status: 'loading' });
    (async () => {
      try {
        const books = await libraryApi.books();
        // Languages only feed the picker; a failure there isn't fatal.
        const languages = await libraryApi.languages().catch(() => [] as LibraryLanguage[]);
        if (live) setState({ status: 'ready', books, languages });
      } catch (e) {
        const oldPath = await libraryApi.onOldPath();
        const message = e instanceof LibraryError ? e.message : 'The library did not answer.';
        if (live) setState({ status: 'not-set-up', oldPath, message });
      }
    })();
    return () => {
      live = false;
    };
  }, [generation]);

  return <LibraryCatalogContext.Provider value={{ state, reload }}>{children}</LibraryCatalogContext.Provider>;
}

export function useLibraryCatalog(): LibraryCatalogValue {
  const v = useContext(LibraryCatalogContext);
  if (!v) throw new Error('useLibraryCatalog must be used inside the Library stack');
  return v;
}

/** The catalogue's books, or none while loading or when the library isn't set up. */
export function useLibraryBooks(): LibraryBook[] {
  const { state } = useLibraryCatalog();
  return state.status === 'ready' ? state.books : [];
}
