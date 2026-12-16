import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: { getBaseUrl: vi.fn() },
}));

vi.mock('../configure.ts', () => ({
  getApiClient: () => mockClient,
}));

import {
  DEFAULT_LIBRARY_LANG,
  KIWIX_PATH,
  LIBRARY_PAGE_LENGTH,
  LibraryError,
  libraryApi,
  libraryArticleCss,
  libraryReaderRoute,
  librarySearchQuery,
  librarySearchBooks,
  bookLanguages,
  isLanguageRefusal,
  localCopyOf,
  parseCatalogEntries,
  parseCatalogLanguages,
  parseContentPath,
  parseKiwixError,
  parseReaderRoute,
  parseSearchXml,
  parseSnippet,
  parseSuggestions,
} from './library.ts';
import { FONTS, resolveTheme, THEME_NAMES } from '../design/tokens.ts';

// Saved replies from a real kiwix-serve (kiwix-tools 3.5.0, libkiwix 12.1.1) over four small
// test ZIMs: three English books and one French one. The *-multilang / search-books-names /
// search-refused-multilang-book / suggest-multilang ones (fix list 35) come from two English
// books, one French book and one book tagged with 11 languages.
const fixture = (name: string) =>
  readFileSync(join(__dirname, '__fixtures__', 'kiwix', name), 'utf8');

describe('libraryApi.url', () => {
  test('is the same-origin /kiwix/ path on web (empty base URL) (D-76)', () => {
    mockClient.getBaseUrl.mockReturnValue('');
    expect(libraryApi.url()).toBe('/kiwix/');
  });

  test('prefixes the server origin on mobile, without doubling the slash', () => {
    mockClient.getBaseUrl.mockReturnValue('http://192.168.1.20:8080/');
    expect(libraryApi.url()).toBe('http://192.168.1.20:8080/kiwix/');
  });

  test('path ends in a slash so kiwix-serve relative links resolve', () => {
    expect(KIWIX_PATH.endsWith('/')).toBe(true);
  });
});

describe('AC-256 parseCatalogEntries', () => {
  test('lists every book with title, description, language, category and icon', () => {
    const books = parseCatalogEntries(fixture('entries.xml'));
    expect(books).toHaveLength(4);
    const med = books.find((b) => b.name === 'wikimed_en_test')!;
    expect(med).toMatchObject({
      title: 'Medical encyclopedia',
      summary: 'WikiMed',
      language: 'eng',
      category: 'wikipedia',
      articleCount: 3,
      sizeBytes: null,
    });
    expect(med.iconUrl).toMatch(/^\/kiwix\/catalog\/v2\/illustration\/[0-9a-f-]+\/\?size=48$/);
    expect(med.id).not.toContain('urn:uuid');
  });

  test('uses the id kiwix-serve puts in content links, not the metadata name (file renamed)', () => {
    // kiwix-serve 3.x names a book after its ZIM file; on the box the files carry a flavour and
    // date (wikipedia_en_all_maxi_2024-01.zim), so `<name>` (wikipedia_en_all) gives 404s.
    const xml = fixture('entries-file-name-differs.xml');
    expect(xml).toContain('<name>wikimed_en_test</name>');
    const [b] = parseCatalogEntries(xml);
    expect(b!.name).toBe('wikimed_en_test_maxi_2026-12');
    mockClient.getBaseUrl.mockReturnValue('');
    expect(libraryApi.contentUrl({ book: b!.name, path: '' })).toBe('/kiwix/content/wikimed_en_test_maxi_2026-12');
  });

  test('a search by the metadata name is refused as "No such book"', () => {
    expect(parseKiwixError(fixture('search-refused-no-such-book.xml'))).toBe('No such book: wikimed_en_test');
  });

  test('decodes entities in titles', () => {
    const fr = parseCatalogEntries(fixture('entries.xml')).find((b) => b.language === 'fra')!;
    expect(fr.title).toBe('Wikipédia');
  });

  test('reads the size from the acquisition link when the book has one', () => {
    const b = parseCatalogEntries(fixture('entries-with-size.xml'))[0]!;
    expect(b.sizeBytes).toBe(60416);
  });

  test('prefixes icons with the server origin on the phone', () => {
    const b = parseCatalogEntries(fixture('entries.xml'), 'https://box.example')[0]!;
    expect(b.iconUrl).toMatch(/^https:\/\/box\.example\/kiwix\/catalog\//);
  });

  test('an empty catalogue is an empty list', () => {
    expect(parseCatalogEntries('<feed xmlns:opds="x"></feed>')).toEqual([]);
  });
});

describe('AC-257 parseCatalogLanguages', () => {
  test('lists languages with their book counts, most books first', () => {
    expect(parseCatalogLanguages(fixture('languages.xml'))).toEqual([
      { code: 'eng', label: 'English', count: 3 },
      { code: 'fra', label: 'français', count: 1 },
    ]);
  });
});

describe('AC-257 search', () => {
  test('parses results as title, book and snippet', () => {
    const page = parseSearchXml(fixture('search-eng.xml'));
    expect(page.total).toBe(7);
    expect(page.offset).toBe(0);
    const first = page.results[0]!;
    expect(first).toMatchObject({
      title: 'Water purification',
      book: 'wikipedia_en_test',
      bookTitle: 'Wikipedia',
      path: 'Water_purification.html',
    });
    expect(first.snippet.filter((p) => p.hit).map((p) => p.text)).toContain('water');
    // Plain text only: no markup reaches the page.
    expect(first.snippet.map((p) => p.text).join('')).not.toMatch(/[<>]/);
  });

  test('an empty result is zero results, not an error', () => {
    expect(parseSearchXml(fixture('search-empty.xml'))).toEqual({ total: 0, offset: 0, results: [] });
  });

  test('snippets never carry markup other than the highlight', () => {
    expect(parseSnippet('a <b>hit</b> &amp; <script>x</script>')).toEqual([
      { text: 'a ', hit: false },
      { text: 'hit', hit: true },
      { text: ' & x', hit: false },
    ]);
  });

  test('(D-78) an all-books search always sends one language, English by default', () => {
    const q = new URLSearchParams(librarySearchQuery({ pattern: 'water' }));
    expect(q.get('books.filter.lang')).toBe(DEFAULT_LIBRARY_LANG);
    expect(DEFAULT_LIBRARY_LANG).toBe('eng');
    expect(q.get('format')).toBe('xml');
    expect(q.get('pageLength')).toBe(String(LIBRARY_PAGE_LENGTH));
    expect(LIBRARY_PAGE_LENGTH).toBe(25);
    expect(q.get('start')).toBe('1');
  });

  test('(D-78) the picked language is sent', () => {
    const q = new URLSearchParams(librarySearchQuery({ pattern: 'eau', lang: 'fra' }));
    expect(q.get('books.filter.lang')).toBe('fra');
  });

  test('a one-book search uses books.name and no language', () => {
    const q = new URLSearchParams(librarySearchQuery({ pattern: 'fever', book: 'wikimed_en_test', lang: 'fra' }));
    expect(q.get('books.name')).toBe('wikimed_en_test');
    expect(q.has('books.filter.lang')).toBe(false);
  });

  test('(fix list 35) a list of books is sent as repeated books.name, not a language filter', () => {
    const q = new URLSearchParams(librarySearchQuery({ pattern: 'water', books: ['a_en', 'b_en'], lang: 'eng' }));
    expect(q.getAll('books.name')).toEqual(['a_en', 'b_en']);
    expect(q.has('books.filter.lang')).toBe(false);
  });

  test('(fix list 35) librarySearchBooks: single-language books only, multi-language ones when no other', () => {
    const b = (name: string, language: string) =>
      ({ id: name, name, title: name, summary: '', language, category: null, articleCount: null, sizeBytes: null, iconUrl: null });
    const books = [b('wiki_en', 'eng'), b('multi', 'eng,fra,deu,nld,spa,ita,por,pol,ara,vie,kor'), b('med_en', 'eng'), b('wiki_fr', 'fra')];
    expect(librarySearchBooks(books, 'eng')).toEqual(['wiki_en', 'med_en']);
    expect(librarySearchBooks(books, 'fra')).toEqual(['wiki_fr']);
    expect(librarySearchBooks(books, 'kor')).toEqual(['multi']);
    expect(librarySearchBooks(books, 'jpn')).toEqual([]);
    expect(bookLanguages(books[1]!)).toHaveLength(11);
  });

  test('"more" asks for the next 25 (kiwix-serve start is 1-based)', () => {
    const q = new URLSearchParams(librarySearchQuery({ pattern: 'x', offset: 25 }));
    expect(q.get('start')).toBe('26');
  });

  test('a refused search gives kiwix-serve\'s reason in plain words', () => {
    expect(parseKiwixError(fixture('search-refused-lang.xml'))).toBe(
      'Two or more books in different languages would participate in search, which may lead to confusing results.',
    );
    expect(parseKiwixError('<html><body><p>No such book: <b>x</b></p></body></html>')).toBe('No such book: x');
    expect(parseKiwixError('')).toBeNull();
  });
});

describe('AC-257 suggestions', () => {
  test('article suggestions open a path; the pattern one runs a search', () => {
    const s = parseSuggestions(JSON.parse(fixture('suggest.json')));
    expect(s[0]).toEqual({ label: 'Water purification', kind: 'article', path: 'Water_purification.html', term: 'Water purification' });
    expect(s[1]).toMatchObject({ kind: 'search', path: null, term: 'wat' });
  });

  test('anything that is not a list is no suggestions', () => {
    expect(parseSuggestions({ error: 1 })).toEqual([]);
    expect(parseSuggestions([null, { kind: 'path' }])).toEqual([]);
  });
});

describe('AC-258 addresses', () => {
  test('content links map to book + path and back to a reader route', () => {
    const loc = parseContentPath('/kiwix/content/wikipedia_en_test/A/Water_purification?x=1#Methods')!;
    expect(loc).toEqual({ book: 'wikipedia_en_test', path: 'A/Water_purification' });
    expect(libraryReaderRoute(loc)).toBe('/library/read/wikipedia_en_test/A/Water_purification');
    expect(parseReaderRoute('/library/read/wikipedia_en_test/A/Water_purification')).toEqual(loc);
  });

  test('absolute frame URLs parse too, and encoded paths stay encoded', () => {
    expect(parseContentPath('https://box.ts.net/kiwix/content/b/A/Caf%C3%A9')).toEqual({ book: 'b', path: 'A/Caf%C3%A9' });
    expect(parseReaderRoute('/library/read/b/A/Caf%C3%A9')).toEqual({ book: 'b', path: 'A/Caf%C3%A9' });
  });

  test('a book with no path is its main page', () => {
    expect(parseContentPath('/kiwix/content/wikimed_en_test')).toEqual({ book: 'wikimed_en_test', path: '' });
    expect(libraryReaderRoute({ book: 'wikimed_en_test', path: '' })).toBe('/library/read/wikimed_en_test');
    expect(parseReaderRoute('/library/read/wikimed_en_test')).toEqual({ book: 'wikimed_en_test', path: '' });
  });

  test('anything else is not an article', () => {
    expect(parseContentPath('/kiwix/catalog/v2/entries')).toBeNull();
    expect(parseContentPath('https://en.wikipedia.org/wiki/Water')).toBeNull();
    expect(parseReaderRoute('/library')).toBeNull();
  });

  test('contentUrl builds the frame address', () => {
    mockClient.getBaseUrl.mockReturnValue('');
    expect(libraryApi.contentUrl({ book: 'b', path: 'A/x' })).toBe('/kiwix/content/b/A/x');
  });
});

describe('AC-260 libraryArticleCss', () => {
  test.each(THEME_NAMES.flatMap((n) => (['dark', 'light'] as const).map((m) => [n, m] as const)))(
    '%s %s: background, text and links come from the theme tokens',
    (name, mode) => {
      const t = resolveTheme(mode, name);
      const css = libraryArticleCss(t, mode, FONTS.lexend.web);
      expect(css).toContain(`background: ${t.surfacePrimary} !important`);
      expect(css).toContain(`color: ${t.textPrimary} !important`);
      expect(css).toContain(`a, a:visited { color: ${t.accent} !important; }`);
      expect(css).toContain(`color-scheme: ${mode}`);
      expect(css).toContain(FONTS.lexend.web);
    },
  );

  test('leaves images and layout alone', () => {
    const css = libraryArticleCss(resolveTheme('dark'), 'dark', 'x');
    expect(css).not.toMatch(/\bimg\b|width|display|margin|padding/);
  });
});

describe('requests', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    mockClient.getBaseUrl.mockReturnValue('');
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });
  const reply = (status: number, body: string) =>
    Promise.resolve(new Response(body, { status }));

  test('books() reads the whole catalogue', async () => {
    fetchMock.mockReturnValue(reply(200, fixture('entries.xml')));
    expect(await libraryApi.books()).toHaveLength(4);
    expect(fetchMock.mock.calls[0]![0]).toBe('/kiwix/catalog/v2/entries?count=-1');
  });

  test('AC-262 books() is "not set up" when /kiwix/ is missing or answers with Forge\'s page', async () => {
    fetchMock.mockReturnValueOnce(reply(502, 'Bad gateway'));
    await expect(libraryApi.books()).rejects.toMatchObject({ kind: 'not-set-up' });
    fetchMock.mockReturnValueOnce(reply(200, '<!doctype html><div id="root"></div>'));
    await expect(libraryApi.books()).rejects.toMatchObject({ kind: 'not-set-up' });
    fetchMock.mockReturnValueOnce(Promise.reject(new TypeError('Failed to fetch')));
    await expect(libraryApi.books()).rejects.toBeInstanceOf(LibraryError);
  });

  test('AC-262 onOldPath() spots kiwix-serve still at /library/', async () => {
    fetchMock.mockReturnValueOnce(reply(200, fixture('entries.xml')));
    expect(await libraryApi.onOldPath()).toBe(true);
    expect(fetchMock.mock.calls[0]![0]).toBe('/library/catalog/v2/entries?count=1');
    fetchMock.mockReturnValueOnce(reply(200, '<!doctype html>'));
    expect(await libraryApi.onOldPath()).toBe(false);
    fetchMock.mockReturnValueOnce(Promise.reject(new Error('down')));
    expect(await libraryApi.onOldPath()).toBe(false);
  });

  test('AC-257 search() throws the refusal reason instead of an empty list', async () => {
    fetchMock.mockReturnValue(reply(400, fixture('search-refused-lang.xml')));
    await expect(libraryApi.search({ pattern: 'water' })).rejects.toMatchObject({
      kind: 'refused',
      message: expect.stringContaining('different languages'),
    });
  });

  test('search() returns parsed results', async () => {
    fetchMock.mockReturnValue(reply(200, fixture('search-eng.xml')));
    const page = await libraryApi.search({ pattern: 'water', lang: 'eng' });
    expect(page.results.length).toBeGreaterThan(0);
    expect(fetchMock.mock.calls[0]![0]).toContain('books.filter.lang=eng');
  });

  test('(fix list 35) an English search covers the English books and leaves the 11-language book out', async () => {
    fetchMock.mockReturnValueOnce(reply(200, fixture('entries-multilang.xml')));
    const books = await libraryApi.books();
    const multi = books.find((b) => b.name === 'foss_cooking_multi')!;
    expect(bookLanguages(multi)).toHaveLength(11);
    const names = librarySearchBooks(books, 'eng');
    expect(names.sort()).toEqual(['wikimed_en_test', 'wikivoyage_en_test']);
    fetchMock.mockReturnValueOnce(reply(200, fixture('search-books-names.xml')));
    const page = await libraryApi.search({ pattern: 'water', books: names, lang: 'eng' });
    expect(page.total).toBeGreaterThan(0);
    expect(new Set(page.results.map((r) => r.book))).toEqual(new Set(names));
    const url = String(fetchMock.mock.calls[1]![0]);
    expect(url).not.toContain('books.filter.lang');
    expect(new URLSearchParams(url.split('?')[1]).getAll('books.name').sort()).toEqual(names);
  });

  test('(fix list 35) a refused one-book search of a multi-language book falls back to title matches', async () => {
    fetchMock.mockReturnValueOnce(reply(400, fixture('search-refused-multilang-book.xml')));
    fetchMock.mockReturnValueOnce(reply(200, fixture('suggest-multilang.json')));
    const page = await libraryApi.search({ pattern: 'water', book: 'foss_cooking_multi' });
    expect(page.titlesOnly).toBe(true);
    expect(page.results).toEqual([
      { title: 'Water cooking', book: 'foss_cooking_multi', bookTitle: '', path: 'water.html', snippet: [] },
    ]);
    expect(String(fetchMock.mock.calls[1]![0])).toContain('suggest?content=foss_cooking_multi');
    expect(isLanguageRefusal('No such book: x')).toBe(false);
  });

  test('(fix list 35) other refusals still throw, and an all-books refusal is not turned into titles', async () => {
    fetchMock.mockReturnValueOnce(reply(400, fixture('search-refused-lang.xml')));
    await expect(libraryApi.search({ pattern: 'water', books: ['a', 'b'] })).rejects.toMatchObject({ kind: 'refused' });
    fetchMock.mockReturnValueOnce(reply(404, fixture('search-refused-no-such-book.xml')));
    await expect(libraryApi.search({ pattern: 'water', book: 'gone' })).rejects.toMatchObject({ kind: 'refused' });
  });

  test('suggest() is empty on failure', async () => {
    fetchMock.mockReturnValue(reply(500, 'x'));
    expect(await libraryApi.suggest('b', 'wa')).toEqual([]);
    fetchMock.mockReturnValue(reply(200, fixture('suggest.json')));
    expect(await libraryApi.suggest('b', 'wa')).toHaveLength(2);
  });
});

describe('Fix 1 localCopyOf: live wiki links open the offline copy', () => {
  const book = (name: string) => ({
    id: name, name, title: name, summary: '', language: 'eng', category: null,
    articleCount: null, sizeBytes: null, iconUrl: null,
  });
  const books = [book('wikipedia_en_all_maxi_2025-11'), book('wikispecies_en_all_maxi_2025-10'), book('foss_cooking')];

  test('a Wikipedia article maps to the same title in the local Wikipedia', () => {
    expect(localCopyOf('https://en.wikipedia.org/wiki/Water_purification#History', books)).toEqual({
      book: 'wikipedia_en_all_maxi_2025-11',
      path: 'Water_purification',
    });
  });

  test('the mobile site and index.php?title= forms map too', () => {
    expect(localCopyOf('https://en.m.wikipedia.org/wiki/Fever', books)?.path).toBe('Fever');
    expect(localCopyOf('https://en.wikipedia.org/w/index.php?title=Fever_(disease)', books)?.path).toBe(
      'Fever_(disease)',
    );
  });

  test('Wikispecies main page opens the local Wikispecies main page', () => {
    expect(localCopyOf('https://species.wikimedia.org/wiki/Main_Page', books)).toEqual({
      book: 'wikispecies_en_all_maxi_2025-10',
      path: '',
    });
  });

  test('no local copy, another language, a tool page or a normal website: null', () => {
    expect(localCopyOf('https://en.wiktionary.org/wiki/water', books)).toBeNull();
    expect(localCopyOf('https://fr.wikipedia.org/wiki/Eau', books)).toBeNull();
    expect(localCopyOf('https://en.wikipedia.org/w/index.php?title=Fever&action=edit', books)).toBeNull();
    expect(localCopyOf('https://en.wikipedia.org/api/rest_v1/page', books)).toBeNull();
    expect(localCopyOf('https://www.wikipedia.org/', books)).toBeNull();
    expect(localCopyOf('https://example.com/wiki/Fever', books)).toBeNull();
    expect(localCopyOf('not a url', books)).toBeNull();
  });
});
