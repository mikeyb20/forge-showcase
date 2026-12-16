import { describe, expect, test } from 'vitest';
import type { LibraryBook } from '@forge/sdk';
import { bookSearchLanguage, categoryLabel, libraryHomeSearch, libraryShelf } from './libraryHome.ts';

function book(name: string, language: string, extra: Partial<LibraryBook> = {}): LibraryBook {
  return {
    id: name, name, title: name, summary: '', language, category: null,
    articleCount: null, sizeBytes: null, iconUrl: null, ...extra,
  };
}

const books = [
  book('wikipedia_en', 'eng', { title: 'Wikipedia', category: 'wikipedia' }),
  book('cooking_en', 'eng', { title: 'Cooking', category: 'stack_exchange' }),
  book('wikipedia_fr', 'fra', { title: 'Wikipédia' }),
  book('multi', 'eng,fra', { title: 'Many' }),
];

describe('AC-257 libraryHomeSearch: one language per search, picker when more than one', () => {
  test('English by default; the picker shows for two or more languages', () => {
    const s = libraryHomeSearch(books, [], null);
    expect(s.lang).toBe('eng');
    expect(s.showPicker).toBe(true);
    expect(s.scope.books).toEqual(['wikipedia_en', 'cooking_en']);
    expect(s.scope.leftOut.map((b) => b.name)).toEqual(['multi']);
    expect(s.placeholder).toBe('Search 2 eng books');
  });

  test('a picked language the library has is searched; one book is a one-book search', () => {
    const s = libraryHomeSearch(books, [
      { code: 'eng', label: 'English', count: 3 },
      { code: 'fra', label: 'Français', count: 2 },
    ], 'fra');
    expect(s.lang).toBe('fra');
    expect(s.scope.book).toBe('wikipedia_fr');
    expect(s.placeholder).toBe('Search 1 Français book');
  });

  test('an unknown picked language falls back; one language hides the picker', () => {
    const one = [books[0]!, books[1]!];
    const s = libraryHomeSearch(one, [], 'deu');
    expect(s.lang).toBe('eng');
    expect(s.showPicker).toBe(false);
    expect(s.placeholder).toBe('Search all 2 books');
  });
});

describe('library shelf', () => {
  test('books sorted by title, filtered by category; categories listed once', () => {
    expect(libraryShelf(books, null).shown.map((b) => b.title)).toEqual(['Cooking', 'Many', 'Wikipedia', 'Wikipédia']);
    expect(libraryShelf(books, null).categories).toEqual(['stack_exchange', 'wikipedia']);
    expect(libraryShelf(books, 'wikipedia').shown.map((b) => b.name)).toEqual(['wikipedia_en']);
    expect(categoryLabel('stack_exchange')).toBe('Stack exchange');
  });

  test("a book's search language is its first", () => {
    expect(bookSearchLanguage(books[3]!, 'eng')).toBe('eng');
    expect(bookSearchLanguage(book('x', ''), 'fra')).toBe('fra');
  });
});
