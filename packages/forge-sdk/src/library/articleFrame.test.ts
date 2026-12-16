import { describe, expect, test } from 'vitest';
import { parseScriptsOrigin, type LibraryBook } from '../api/library';
import {
  ARTICLE_SANDBOX,
  ARTICLE_SANDBOX_SCRIPTS,
  ARTICLE_SANDBOX_SCRIPTS_OPAQUE,
  isolatedArticleUrl,
  articleSandbox,
  classifyLink,
  defaultLibraryLanguage,
  fontFamilies,
  isOnlineLink,
  libraryBookDetail,
  libraryLanguagesOf,
  librarySearchScope,
  parsePageColours,
  parseScriptBooks,
  serializeScriptBooks,
  splitUrl,
  urlOrigin,
  withScriptBook,
} from './articleFrame';

const ORIGIN = 'https://box.example';
const here = { book: 'wikipedia_en_test', path: 'Water_purification.html' };

function book(name: string, language: string, extra: Partial<LibraryBook> = {}): LibraryBook {
  return {
    id: name, name, title: name, summary: '', language, category: null,
    articleCount: null, sizeBytes: null, iconUrl: null, ...extra,
  };
}

describe('splitUrl (no URL class: Hermes-safe)', () => {
  test('splits an absolute address like the URL class does', () => {
    const href = 'https://Box.Example:443/kiwix/content/b/A%20b.html?x=1#Top';
    const u = splitUrl(href)!;
    const ref = new URL(href);
    expect(u.protocol).toBe(ref.protocol);
    expect(u.origin).toBe(ref.origin);
    expect(u.pathname).toBe(ref.pathname);
    expect(u.search).toBe(ref.search);
    expect(u.hash).toBe(ref.hash);
  });

  test('keeps a non-default port and drops user info from the origin', () => {
    expect(splitUrl('http://u:p@host:8091/x')!.origin).toBe('http://host:8091');
    expect(splitUrl('http://host:80')!).toMatchObject({ origin: 'http://host', pathname: '/' });
  });

  test('schemes without a host, and junk', () => {
    expect(splitUrl('mailto:a@b.c')).toMatchObject({ protocol: 'mailto:', origin: 'null', pathname: 'a@b.c' });
    expect(splitUrl('relative/link')).toBeNull();
    expect(splitUrl('')).toBeNull();
    expect(splitUrl('https://')).toBeNull();
    expect(urlOrigin('https://box.example/kiwix/')).toBe(ORIGIN);
    expect(urlOrigin('nope')).toBe('');
  });

  test('a hash containing slashes or a question mark stays in the hash', () => {
    expect(splitUrl('https://h/p#/a/b?c')).toMatchObject({ pathname: '/p', search: '', hash: '#/a/b?c' });
  });
});

describe('AC-259 classifyLink', () => {
  test('another article in the library opens in the reader through the Forge address', () => {
    expect(classifyLink(`${ORIGIN}/kiwix/content/wikipedia_en_test/Filtration.html`, here, ORIGIN)).toEqual({
      kind: 'article',
      loc: { book: 'wikipedia_en_test', path: 'Filtration.html' },
      hash: '',
    });
  });

  test('an article in another book also stays inside Forge, keeping its anchor', () => {
    expect(classifyLink(`${ORIGIN}/kiwix/content/wikimed_en_test/Fever.html#Signs`, here, ORIGIN)).toMatchObject({
      kind: 'article',
      loc: { book: 'wikimed_en_test', path: 'Fever.html' },
      hash: '#Signs',
    });
  });

  test('an anchor on the same page just scrolls', () => {
    expect(classifyLink(`${ORIGIN}/kiwix/content/wikipedia_en_test/Water_purification.html#Methods`, here, ORIGIN)).toEqual({
      kind: 'anchor',
      hash: '#Methods',
    });
  });

  test('an outside website leaves Forge', () => {
    expect(classifyLink('https://en.wikipedia.org/wiki/Water', here, ORIGIN)).toEqual({
      kind: 'outside',
      href: 'https://en.wikipedia.org/wiki/Water',
    });
    expect(classifyLink('mailto:a@example.org', here, ORIGIN).kind).toBe('outside');
    expect(classifyLink('http://box.example/kiwix/content/b/x', here, ORIGIN).kind).toBe('outside');
  });

  test('other kiwix-serve pages load in the reader; javascript: links and junk are left alone', () => {
    expect(classifyLink(`${ORIGIN}/kiwix/catalog/v2/entries`, here, ORIGIN).kind).toBe('frame');
    expect(classifyLink('javascript:void(0)', here, ORIGIN).kind).toBe('ignore');
    expect(classifyLink('not a url', here, ORIGIN).kind).toBe('ignore');
  });
});

describe('Fix 1 isOnlineLink', () => {
  test('only http(s) links leaving the library without an offline copy', () => {
    const local = (h: string) => h.includes('wikipedia');
    expect(isOnlineLink('https://foss.cooking/recipe', ORIGIN, local)).toBe(true);
    expect(isOnlineLink('https://en.wikipedia.org/wiki/Fever', ORIGIN, local)).toBe(false);
    expect(isOnlineLink(`${ORIGIN}/kiwix/content/b/Page`, ORIGIN, local)).toBe(false);
    expect(isOnlineLink('mailto:a@b.c', ORIGIN, local)).toBe(false);
  });
});

describe('F-33 fontFamilies', () => {
  test('named families without quotes or generic names', () => {
    expect(fontFamilies("'Lexend Variable', Lexend, system-ui, sans-serif")).toEqual(['Lexend Variable', 'Lexend']);
    expect(fontFamilies('system-ui, -apple-system, sans-serif')).toEqual([]);
  });
});

describe('AC-261 and book scripts: choices kept per device', () => {
  test('page colours default to Forge', () => {
    expect(parsePageColours(null)).toBe('forge');
    expect(parsePageColours('junk')).toBe('forge');
    expect(parsePageColours('book')).toBe('book');
  });

  test('trusted books round-trip; junk is an empty set', () => {
    const on = withScriptBook(new Set(), 'foss_cooking', true);
    expect(on.has('foss_cooking')).toBe(true);
    expect(serializeScriptBooks(withScriptBook(on, 'a_book', true))).toBe('["a_book","foss_cooking"]');
    expect(parseScriptBooks('["x",3,"y"]')).toEqual(new Set(['x', 'y']));
    expect(withScriptBook(on, 'foss_cooking', false).size).toBe(0);
    expect(parseScriptBooks('{bad json').size).toBe(0);
    expect(parseScriptBooks(null).size).toBe(0);
    expect(parseScriptBooks('{"a":1}').size).toBe(0);
  });

  test('the frame sandbox never lets an article navigate the Forge tab or open popups', () => {
    for (const sb of [ARTICLE_SANDBOX, ARTICLE_SANDBOX_SCRIPTS, ARTICLE_SANDBOX_SCRIPTS_OPAQUE]) {
      expect(sb).not.toMatch(/allow-top-navigation|allow-popups/);
    }
    expect(ARTICLE_SANDBOX).not.toMatch(/allow-scripts/);
    expect(articleSandbox(false)).toBe(ARTICLE_SANDBOX);
    expect(articleSandbox(false, true)).toBe(ARTICLE_SANDBOX);
  });

  test('audit S-04: book scripts never run on Forge\'s own origin', () => {
    // On the games origin the frame keeps that origin; with none it gets an opaque one.
    expect(articleSandbox(true, true)).toBe(ARTICLE_SANDBOX_SCRIPTS);
    expect(articleSandbox(true, false)).toBe(ARTICLE_SANDBOX_SCRIPTS_OPAQUE);
    expect(articleSandbox(true)).toMatch(/allow-scripts/);
    expect(articleSandbox(true)).not.toMatch(/allow-same-origin/);
    expect(isolatedArticleUrl('https://box.ts.net/kiwix/content/foss_cooking/A/Soup?x=1#top', 'https://box.ts.net:8443')).toBe(
      'https://box.ts.net:8443/kiwix/content/foss_cooking/A/Soup?x=1#top',
    );
    expect(isolatedArticleUrl('/kiwix/content/b/A', 'http://127.0.0.1:18082/')).toBe(
      'http://127.0.0.1:18082/kiwix/content/b/A',
    );
    expect(parseScriptsOrigin({ scripts_origin: 'https://box.ts.net:8443' })).toBe('https://box.ts.net:8443');
    for (const bad of [null, {}, { scripts_origin: null }, { scripts_origin: 'javascript:alert(1)' },
      { scripts_origin: 'https://a/b' }, { scripts_origin: 3 }]) {
      expect(parseScriptsOrigin(bad)).toBeNull();
    }
  });
});

describe('AC-257 catalogue helpers', () => {
  const books = [
    book('wikipedia_en', 'eng', { sizeBytes: 2048 }),
    book('cooking_en', 'eng', { articleCount: 1200 }),
    book('wikipedia_fr', 'fra'),
    book('multi', 'eng,fra,deu'),
  ];

  test('languages come from the catalogue, else from the books', () => {
    const fromCatalog = [{ code: 'fra', label: 'Français', count: 1 }];
    expect(libraryLanguagesOf(books, fromCatalog)).toEqual(fromCatalog);
    expect(libraryLanguagesOf(books, []).map((l) => [l.code, l.count])).toEqual([
      ['eng', 2],
      ['fra', 1],
      ['deu', 1],
    ]);
  });

  test('chip counts the books a search covers, not multi-language ones (P2)', () => {
    const fromCatalog = [
      { code: 'eng', label: 'English', count: 3 },
      { code: 'deu', label: 'Deutsch', count: 1 },
    ];
    // English search covers the two English-only books; German has only the multi book,
    // which is what its search falls back to.
    expect(libraryLanguagesOf(books, fromCatalog).map((l) => [l.code, l.count])).toEqual([
      ['eng', 2],
      ['deu', 1],
    ]);
  });

  test('English by default, else the language with the most books', () => {
    expect(defaultLibraryLanguage([])).toBe('eng');
    expect(defaultLibraryLanguage([{ code: 'fra', label: 'f', count: 2 }, { code: 'eng', label: 'e', count: 1 }])).toBe('eng');
    expect(defaultLibraryLanguage([{ code: 'fra', label: 'f', count: 2 }])).toBe('fra');
  });

  test('a book line shows its size, else its article count', () => {
    expect(libraryBookDetail(books[0]!)).toBe('2.0 KB');
    expect(libraryBookDetail(books[1]!)).toMatch(/^1.?200 articles$/);
    expect(libraryBookDetail(books[2]!)).toBeNull();
  });

  test('a search scope holds only single-language books and names the multi-language ones left out', () => {
    expect(librarySearchScope(books, 'eng')).toEqual({
      books: ['wikipedia_en', 'cooking_en'],
      book: null,
      leftOut: [books[3]],
    });
    expect(librarySearchScope(books, 'fra')).toMatchObject({ books: ['wikipedia_fr'], book: 'wikipedia_fr' });
    expect(librarySearchScope(books, 'deu')).toEqual({ books: ['multi'], book: 'multi', leftOut: [] });
  });
});
