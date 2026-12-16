/**
 * Fix list 35 against a real kiwix-serve. Skipped unless KIWIX_TEST_URL points at one
 * (e.g. http://localhost:8090, serving at /kiwix/) that holds at least two English books
 * and one book tagged with several languages including English. Recipe: docs/offline.md
 * "Testing search against a real kiwix-serve".
 */
import { describe, expect, test, vi } from 'vitest';

const BASE = process.env.KIWIX_TEST_URL;

vi.mock('../configure.ts', () => ({
  getApiClient: () => ({ getBaseUrl: () => process.env.KIWIX_TEST_URL ?? '' }),
}));

import { bookLanguages, libraryApi, librarySearchBooks } from './library.ts';

describe.skipIf(!BASE)('fix list 35: English search with a multi-language book (live kiwix-serve)', () => {
  test('the old language filter is refused, the explicit book list answers', async () => {
    const books = await libraryApi.books();
    expect(books.some((b) => bookLanguages(b).length > 1 && bookLanguages(b).includes('eng'))).toBe(true);
    await expect(libraryApi.search({ pattern: 'water', lang: 'eng' })).rejects.toMatchObject({ kind: 'refused' });
    const names = librarySearchBooks(books, 'eng');
    expect(names.length).toBeGreaterThan(1);
    const page = await libraryApi.search({ pattern: 'water', books: names });
    expect(page.total).toBeGreaterThan(0);
    expect(page.titlesOnly).toBeUndefined();
  });

  test('a multi-language book alone answers (full text, or titles where kiwix-serve refuses)', async () => {
    const books = await libraryApi.books();
    const multi = books.find((b) => bookLanguages(b).length > 1)!;
    const page = await libraryApi.search({ pattern: 'water', book: multi.name });
    expect(page.results.length).toBeGreaterThan(0);
  });
});
