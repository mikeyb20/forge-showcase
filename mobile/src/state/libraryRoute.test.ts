import { describe, expect, test } from 'vitest';
import { libraryReaderRoute, librarySearchRoute } from '@forge/sdk';
import { parseLibraryRoute } from './libraryRoute.ts';
import { resolveAssistantRoute } from './assistantRoute.ts';

describe('AC-265 parseLibraryRoute: web Library routes open the in-app screens', () => {
  test('the Library home, with its search and language', () => {
    expect(parseLibraryRoute('/library')).toEqual({ screen: 'LibraryHome', params: {} });
    expect(parseLibraryRoute('/library/')).toEqual({ screen: 'LibraryHome', params: {} });
    expect(parseLibraryRoute(librarySearchRoute('water filter'))).toEqual({
      screen: 'LibraryHome',
      params: { q: 'water filter' },
    });
    expect(parseLibraryRoute('/library?q=a%3Db+c&lang=fra')).toEqual({
      screen: 'LibraryHome',
      params: { q: 'a=b c', lang: 'fra' },
    });
  });

  test("a book's page and its own search", () => {
    expect(parseLibraryRoute(librarySearchRoute('basil', 'foss_cooking_en'))).toEqual({
      screen: 'LibraryBook',
      params: { book: 'foss_cooking_en', q: 'basil' },
    });
    expect(parseLibraryRoute('/library/book/a%20b')).toEqual({ screen: 'LibraryBook', params: { book: 'a b' } });
  });

  test('an article, its path still encoded, with its anchor', () => {
    const route = libraryReaderRoute({ book: 'wikipedia_en_all', path: 'A/Caf%C3%A9' });
    expect(parseLibraryRoute(`${route}#History`)).toEqual({
      screen: 'LibraryArticle',
      params: { book: 'wikipedia_en_all', path: 'A/Caf%C3%A9', hash: '#History' },
    });
    expect(parseLibraryRoute('/library/read/wikipedia_en_all')).toEqual({
      screen: 'LibraryArticle',
      params: { book: 'wikipedia_en_all', path: '' },
    });
  });

  test('anything else is not a Library route; a junk escape does not throw', () => {
    for (const p of ['/libraryx', '/notes', '/library/other/x', '', null]) expect(parseLibraryRoute(p)).toBeNull();
    expect(parseLibraryRoute('/library?q=%E0%A4')).toEqual({ screen: 'LibraryHome', params: { q: '%E0%A4' } });
  });

  test('assistant routes to the Library open it in the app, not the browser', () => {
    expect(resolveAssistantRoute('/library/read/b/Page')).toEqual({
      kind: 'library',
      nav: { screen: 'LibraryArticle', params: { book: 'b', path: 'Page' } },
    });
    expect(resolveAssistantRoute('/library/book/b?q=x')).toEqual({
      kind: 'library',
      nav: { screen: 'LibraryBook', params: { book: 'b', q: 'x' } },
    });
    expect(resolveAssistantRoute('/library/other')).toBeNull();
  });
});
