import {
  bookLanguages,
  defaultLibraryLanguage,
  libraryLanguagesOf,
  librarySearchScope,
  type LibraryBook,
  type LibraryLanguage,
  type LibrarySearchScope,
} from '@forge/sdk';

/** What the Library home's search box and language picker show (AC-257, D-78). */
export interface LibraryHomeSearch {
  /** Languages to pick from; the picker shows only when there are two or more. */
  languages: LibraryLanguage[];
  showPicker: boolean;
  /** The language searched: the picked one if the library has it, else English or the biggest. */
  lang: string;
  scope: LibrarySearchScope;
  placeholder: string;
}

export function libraryHomeSearch(
  books: readonly LibraryBook[],
  catalogLanguages: readonly LibraryLanguage[],
  picked: string | null | undefined,
): LibraryHomeSearch {
  const languages = libraryLanguagesOf(books, catalogLanguages);
  const lang = picked && languages.some((l) => l.code === picked) ? picked : defaultLibraryLanguage(languages);
  const showPicker = languages.length > 1;
  const scope = librarySearchScope(books, lang);
  const label = languages.find((l) => l.code === lang)?.label ?? lang;
  const n = scope.books.length;
  const placeholder = showPicker
    ? `Search ${n} ${label} ${n === 1 ? 'book' : 'books'}`
    : `Search all ${books.length} ${books.length === 1 ? 'book' : 'books'}`;
  return { languages, showPicker, lang, scope, placeholder };
}

/** The language a one-book search uses: the book's first, else the library's default. */
export function bookSearchLanguage(book: Pick<LibraryBook, 'language'>, fallback: string): string {
  return bookLanguages(book)[0] ?? fallback;
}

/** Books sorted by title, optionally only one category; and the categories to filter by. */
export function libraryShelf(
  books: readonly LibraryBook[],
  category: string | null,
): { categories: string[]; shown: LibraryBook[] } {
  const categories = [...new Set(books.map((b) => b.category).filter((c): c is string => !!c))].sort();
  const sorted = [...books].sort((a, b) => a.title.localeCompare(b.title));
  return { categories, shown: category ? sorted.filter((b) => b.category === category) : sorted };
}

/** "Medicine" from "medicine", "Stack exchange" from "stack_exchange". */
export function categoryLabel(c: string): string {
  return c.charAt(0).toUpperCase() + c.slice(1).replace(/[_-]+/g, ' ');
}
