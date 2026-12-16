import { getApiClient } from '../configure.ts';
import type { ResolvedTheme, ThemeMode } from '../design/tokens.ts';

/**
 * Old path of the offline library. Until the box change in docs/offline.md, the front door
 * sent `/library/` to kiwix-serve; since F-40 (D-76) Forge owns `/library` and kiwix-serve
 * answers at {@link KIWIX_PATH}. Kept so the Library page can tell "kiwix-serve still on the
 * old path" apart from "not set up at all".
 */
export const LIBRARY_PATH = '/library/';

/**
 * Path kiwix-serve is published at, on the same host as Forge (`tailscale serve --set-path
 * /kiwix`). Not a Forge API route: no Forge login, tailnet only. See docs/offline.md.
 */
export const KIWIX_PATH = '/kiwix/';

/** Full-text results per page on the Library page (AC-257). */
export const LIBRARY_PAGE_LENGTH = 25;

/** Language searched when nothing else is picked (D-78). ISO 639-3, as kiwix-serve uses. */
export const DEFAULT_LIBRARY_LANG = 'eng';

export interface LibraryBook {
  id: string;
  /**
   * The book's id in kiwix-serve addresses (`content/{name}/...`, `books.name`, `suggest?content=`).
   * kiwix-serve names a book after its ZIM file (e.g. `wikipedia_en_all_maxi_2024-01`), which is
   * often not the `<name>` in its metadata (`wikipedia_en_all`), so it comes from the content link.
   */
  name: string;
  title: string;
  summary: string;
  /** ISO 639-3 code(s), comma separated for multi-language books. */
  language: string;
  category: string | null;
  articleCount: number | null;
  /** Bytes, when the catalogue knows the download size (only books added with a URL). */
  sizeBytes: number | null;
  /** Absolute URL of the book's 48 px icon, when it has one. */
  iconUrl: string | null;
}

export interface LibraryLanguage {
  code: string;
  label: string;
  count: number;
}

/** A piece of a search snippet; `hit` marks the words kiwix-serve highlighted. */
export interface SnippetPart {
  text: string;
  hit: boolean;
}

export interface LibrarySearchResult {
  title: string;
  book: string;
  bookTitle: string;
  /** Path inside the book, still URL-encoded as kiwix-serve gave it. */
  path: string;
  snippet: SnippetPart[];
}

export interface LibrarySearchPage {
  total: number;
  /** 0-based offset of the first result on this page. */
  offset: number;
  results: LibrarySearchResult[];
  /**
   * True when kiwix-serve refused a full-text search of a multi-language book and these are
   * title matches instead (fix list 35). No snippets, no further pages.
   */
  titlesOnly?: boolean;
}

export interface LibrarySuggestion {
  /** Text to show. */
  label: string;
  /** 'article' opens `path` straight away; 'search' runs a full-text search for `term`. */
  kind: 'article' | 'search';
  path: string | null;
  term: string;
}

export type LibraryErrorKind = 'not-set-up' | 'refused' | 'network';

/** Every failure from kiwix-serve, with the reason in plain words where it gave one. */
export class LibraryError extends Error {
  readonly kind: LibraryErrorKind;
  constructor(kind: LibraryErrorKind, message: string) {
    super(message);
    this.name = 'LibraryError';
    this.kind = kind;
  }
}

// ─── Pure parsing (saved sample replies in __fixtures__/kiwix) ─────────────────────────────
// No DOMParser: the SDK also runs in React Native, which has none. kiwix-serve's XML is
// generated from fixed templates, so tag-level matching is enough.

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
};

export function decodeXmlText(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function blocks(xml: string, tag: string): string[] {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'g');
  return [...xml.matchAll(re)].map((m) => m[1] ?? '');
}

function text(xml: string, tag: string): string | null {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(xml);
  return m ? decodeXmlText((m[1] ?? '').trim()) : null;
}

function attr(tagSource: string, name: string): string | null {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tagSource);
  return m ? decodeXmlText(m[1] ?? '') : null;
}

function links(xml: string): string[] {
  return [...xml.matchAll(/<link\b[^>]*>/g)].map((m) => m[0]);
}

function toNumber(s: string | null): number | null {
  if (s == null || s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Strip the kiwix-serve root (`/kiwix/`) from a root-relative link: "content/x" etc. */
function underRoot(href: string, root: string): string | null {
  const i = href.indexOf(root);
  return i === -1 ? null : href.slice(i + root.length);
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Books from `catalog/v2/entries` (OPDS). `origin` prefixes icon links ('' on web). */
export function parseCatalogEntries(xml: string, origin = ''): LibraryBook[] {
  return blocks(xml, 'entry').map((entry) => {
    const ls = links(entry);
    const thumb = ls.find((l) => attr(l, 'rel') === 'http://opds-spec.org/image/thumbnail');
    const acq = ls.find((l) => (attr(l, 'rel') ?? '').startsWith('http://opds-spec.org/acquisition'));
    const html = ls.find((l) => attr(l, 'type') === 'text/html');
    const htmlHref = html ? attr(html, 'href') : null;
    const linkPath = htmlHref ? underRoot(htmlHref, KIWIX_PATH) : null;
    const fromLink = linkPath?.startsWith('content/') ? safeDecode(linkPath.slice('content/'.length).replace(/\/.*$/, '')) : null;
    const id = (text(entry, 'id') ?? '').replace(/^urn:uuid:/, '');
    const category = text(entry, 'category');
    const thumbHref = thumb ? attr(thumb, 'href') : null;
    return {
      id,
      name: fromLink || text(entry, 'name') || id,
      title: text(entry, 'title') ?? '',
      summary: text(entry, 'summary') ?? '',
      language: text(entry, 'language') ?? '',
      category: category ? category : null,
      articleCount: toNumber(text(entry, 'articleCount')),
      sizeBytes: acq ? toNumber(attr(acq, 'length')) : null,
      iconUrl: thumbHref ? origin + thumbHref : null,
    };
  });
}

/** Languages from `catalog/v2/languages`, most books first. */
export function parseCatalogLanguages(xml: string): LibraryLanguage[] {
  return blocks(xml, 'entry')
    .map((entry) => ({
      code: text(entry, 'dc:language') ?? '',
      label: text(entry, 'title') ?? '',
      count: toNumber(text(entry, 'thr:count')) ?? 0,
    }))
    .filter((l) => l.code !== '')
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/** Split kiwix-serve's `<b>`-highlighted snippet into plain text parts (never raw HTML). */
export function parseSnippet(raw: string): SnippetPart[] {
  const parts: SnippetPart[] = [];
  const re = /<b>([\s\S]*?)<\/b>/gi;
  let last = 0;
  const push = (s: string, hit: boolean) => {
    const t = decodeXmlText(s.replace(/<[^>]*>/g, ''));
    if (t) parts.push({ text: t, hit });
  };
  for (const m of raw.matchAll(re)) {
    push(raw.slice(last, m.index), false);
    push(m[1] ?? '', true);
    last = (m.index ?? 0) + m[0].length;
  }
  push(raw.slice(last), false);
  return parts;
}

/** Results from `search?format=xml` (RSS + OpenSearch). */
export function parseSearchXml(xml: string): LibrarySearchPage {
  const total = toNumber(text(xml, 'opensearch:totalResults')) ?? 0;
  const start = toNumber(text(xml, 'opensearch:startIndex')) ?? 1;
  const results = blocks(xml, 'item').flatMap((item): LibrarySearchResult[] => {
    const link = text(item, 'link') ?? '';
    const loc = parseContentPath(link);
    if (!loc) return [];
    const bookBlock = blocks(item, 'book')[0] ?? '';
    const descM = /<description>([\s\S]*?)<\/description>/.exec(item);
    return [{
      title: text(item, 'title') ?? '',
      book: loc.book,
      bookTitle: text(bookBlock, 'title') ?? loc.book,
      path: loc.path,
      snippet: descM ? parseSnippet(descM[1] ?? '') : [],
    }];
  });
  return { total, offset: Math.max(0, start - 1), results };
}

/** Suggestions from `suggest?content=&term=` (JSON). */
export function parseSuggestions(json: unknown): LibrarySuggestion[] {
  if (!Array.isArray(json)) return [];
  return json.flatMap((s): LibrarySuggestion[] => {
    if (typeof s !== 'object' || s === null) return [];
    const o = s as Record<string, unknown>;
    const value = typeof o.value === 'string' ? o.value.trim() : '';
    if (!value) return [];
    if (o.kind === 'path' && typeof o.path === 'string') {
      return [{ label: value, kind: 'article', path: o.path, term: value }];
    }
    if (o.kind === 'pattern') {
      return [{ label: `Search for "${value}"`, kind: 'search', path: null, term: value }];
    }
    return [];
  });
}

/**
 * kiwix-serve's reason for refusing a request, in plain words. Its error replies are XML
 * (`<error>` + `<detail>` lines, with a malformed prolog) or HTML; the last detail is the
 * useful one, e.g. "Two or more books in different languages would participate in search".
 */
export function parseKiwixError(body: string): string | null {
  const details = [...body.matchAll(/<detail>([\s\S]*?)<\/detail>/g)]
    .map((m) => decodeXmlText((m[1] ?? '').replace(/<[^>]*>/g, '')).trim())
    .filter((d) => d && !/is not a valid request/.test(d));
  if (details.length) return details[details.length - 1] ?? null;
  const err = /<error>([\s\S]*?)<\/error>/.exec(body);
  if (err) return decodeXmlText(err[1] ?? '').trim() || null;
  const p = [...body.matchAll(/<p>([\s\S]*?)<\/p>/g)]
    .map((m) => decodeXmlText((m[1] ?? '').replace(/<[^>]*>/g, '')).trim())
    .filter(Boolean);
  return p.length ? p.join(' ') : null;
}

/** True when a reply is an OPDS feed from kiwix-serve (not Forge's own index.html). */
export function isOpdsFeed(body: string): boolean {
  return /<feed[\s>]/.test(body) && body.includes('opds');
}

// ─── Addresses ─────────────────────────────────────────────────────────────────────────

/** Where an article lives: book name and its path inside the book (URL-encoded). */
export interface LibraryLocation {
  book: string;
  path: string;
}

/**
 * Book and path from a kiwix-serve content address (`/kiwix/content/BOOK/PATH`, absolute
 * URL or path, with or without query/hash), or null for anything else.
 */
export function parseContentPath(href: string): LibraryLocation | null {
  const noHash = (href.split('#')[0] ?? '').split('?')[0] ?? '';
  const rest = underRoot(noHash, `${KIWIX_PATH}content/`);
  if (rest == null) return null;
  const slash = rest.indexOf('/');
  if (slash <= 0) return rest ? { book: rest, path: '' } : null;
  return { book: rest.slice(0, slash), path: rest.slice(slash + 1) };
}

/** Forge route that shows an article: `/library/read/BOOK/PATH` (AC-258). */
export function libraryReaderRoute(loc: LibraryLocation): string {
  return `/library/read/${encodeURIComponent(loc.book)}${loc.path ? `/${loc.path}` : ''}`;
}

/** Book and path from a Forge reader route (the browser's raw, still-encoded pathname). */
export function parseReaderRoute(pathname: string): LibraryLocation | null {
  const m = /^\/library\/read\/([^/]+)(?:\/(.*))?$/.exec(pathname);
  if (!m) return null;
  return { book: decodeSafe(m[1] ?? ''), path: m[2] ?? '' };
}

// ─── Theme style sheet for articles (D-75, AC-260) ─────────────────────────────────────

/** id of the <style> element Forge adds to each article. */
export const LIBRARY_THEME_STYLE_ID = 'forge-library-theme';

/**
 * The style sheet Forge adds to an article: Forge background, text and link colours and the
 * chosen font. Images and page layout stay the book's own. One pure function for web and
 * phone (M-45). `fontFamily` is the CSS stack (FONTS[name].web on web).
 */
export function libraryArticleCss(theme: ResolvedTheme, mode: ThemeMode, fontFamily: string): string {
  const mono = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
  return [
    `:root { color-scheme: ${mode}; }`,
    `html, body { background: ${theme.surfacePrimary} !important; color: ${theme.textPrimary} !important; }`,
    `body, body *:not(code):not(pre):not(kbd):not(samp):not(tt):not(math):not(svg):not(svg *) { font-family: ${fontFamily} !important; }`,
    `code, pre, kbd, samp, tt { font-family: ${mono} !important; }`,
    // Common wrappers that paint their own white page over the body (mwoffliner, Stack
    // Exchange, iFixit). Tables, info boxes and diagrams keep their own colours.
    `#content, #mw-content-text, .mw-body, .content, main, article { background-color: transparent !important; color: inherit !important; }`,
    `h1, h2, h3, h4, h5, h6, p, li, dt, dd, blockquote, figcaption, caption { color: inherit; }`,
    `a, a:visited { color: ${theme.accent} !important; }`,
    `a:hover, a:focus { color: ${theme.accentHover} !important; }`,
    `hr, h1, h2 { border-color: ${theme.borderDefault} !important; }`,
    `::selection { background: ${theme.accentMuted}; }`,
  ].join('\n');
}

// ─── Requests (same origin on web; server origin + path on the phone) ─────────────────

function origin(): string {
  return getApiClient().getBaseUrl().replace(/\/+$/, '');
}

async function getText(url: string): Promise<{ ok: boolean; status: number; body: string }> {
  let res: Response;
  try {
    res = await fetch(url, { credentials: 'omit' });
  } catch {
    throw new LibraryError('not-set-up', 'The library did not answer.');
  }
  return { ok: res.ok, status: res.status, body: await res.text() };
}

export interface LibrarySearchOptions {
  pattern: string;
  /** Search one book (`books.name`). Wins over `books` and `lang`. */
  book?: string;
  /**
   * Search exactly these books (`books.name`, repeated). Wins over `lang`. Use
   * {@link librarySearchBooks} to pick them: books that hold only the chosen language.
   */
  books?: readonly string[];
  /** Language for an all-books search (D-78) when no `books` list is given. Defaults to English. */
  lang?: string;
  /** 0-based offset ("more" asks for the next page). */
  offset?: number;
  pageLength?: number;
}

/** The ISO 639-3 codes of a book (its `language` is comma separated for multi-language books). */
export function bookLanguages(book: Pick<LibraryBook, 'language'>): string[] {
  return book.language.split(',').map((c) => c.trim()).filter(Boolean);
}

/**
 * The books an all-books search in `lang` covers (fix list 35). kiwix-serve refuses any search
 * whose books don't share one language, and `books.filter.lang=eng` also picks a book tagged
 * `eng,fra,deu,...`, so one multi-language book broke every English search. So: the books that
 * hold only `lang`. When the library has none, the multi-language books that hold it (a single
 * one can still be searched on its own; several are refused with kiwix-serve's reason).
 * Returned by `name`, in catalogue order.
 */
export function librarySearchBooks(books: readonly LibraryBook[], lang: string): string[] {
  const single = books.filter((b) => {
    const l = bookLanguages(b);
    return l.length === 1 && l[0] === lang;
  });
  const picked = single.length ? single : books.filter((b) => bookLanguages(b).includes(lang));
  return picked.map((b) => b.name);
}

/** Query string for a search: one book, a list of same-language books, or one language; never all books (D-78). */
export function librarySearchQuery(opts: LibrarySearchOptions): string {
  const q = new URLSearchParams({ pattern: opts.pattern, format: 'xml' });
  if (opts.book) q.set('books.name', opts.book);
  else if (opts.books && opts.books.length) for (const b of opts.books) q.append('books.name', b);
  else q.set('books.filter.lang', opts.lang || DEFAULT_LIBRARY_LANG);
  q.set('start', String((opts.offset ?? 0) + 1));
  q.set('pageLength', String(opts.pageLength ?? LIBRARY_PAGE_LENGTH));
  return q.toString();
}

/** `scripts_origin` from the server: a bare http(s) origin, or null for anything else. */
export function parseScriptsOrigin(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const v = (body as { scripts_origin?: unknown }).scripts_origin;
  if (typeof v !== 'string' || !/^https?:\/\/[^/?#\s]+$/.test(v)) return null;
  return v;
}

export const libraryApi = {
  /** Absolute URL of the raw kiwix-serve site (no Forge shell). */
  url(): string {
    return origin() + KIWIX_PATH;
  },

  /** Absolute URL of an article (or a book's main page when `path` is empty). */
  contentUrl(loc: LibraryLocation): string {
    return `${origin()}${KIWIX_PATH}content/${encodeURIComponent(loc.book)}${loc.path ? `/${loc.path}` : ''}`;
  },

  /**
   * Audit S-04: the origin where a book whose own scripts run is opened (the games origin,
   * with kiwix-serve mapped at /kiwix there too), or null when the server has none. Never
   * throws: an error counts as none, and the reader then uses an opaque-origin frame.
   */
  async scriptsOrigin(): Promise<string | null> {
    try {
      const r = await getApiClient().get<unknown>('/api/v1/library/frame-origin');
      return parseScriptsOrigin(r);
    } catch {
      return null;
    }
  },

  /** Every book kiwix-serve reports. Throws LibraryError 'not-set-up' when it isn't there. */
  async books(): Promise<LibraryBook[]> {
    const r = await getText(`${origin()}${KIWIX_PATH}catalog/v2/entries?count=-1`);
    if (!r.ok || !isOpdsFeed(r.body)) {
      throw new LibraryError('not-set-up', `The library is not set up (HTTP ${r.status}).`);
    }
    return parseCatalogEntries(r.body, origin());
  },

  /** Languages the library holds, most books first. */
  async languages(): Promise<LibraryLanguage[]> {
    const r = await getText(`${origin()}${KIWIX_PATH}catalog/v2/languages`);
    if (!r.ok || !isOpdsFeed(r.body)) {
      throw new LibraryError('not-set-up', `The library is not set up (HTTP ${r.status}).`);
    }
    return parseCatalogLanguages(r.body);
  },

  /**
   * True when kiwix-serve still answers at the old `/library/` path (box change in
   * docs/offline.md not done yet). Never throws.
   */
  async onOldPath(): Promise<boolean> {
    try {
      const r = await getText(`${origin()}${LIBRARY_PATH}catalog/v2/entries?count=1`);
      return r.ok && isOpdsFeed(r.body);
    } catch {
      return false;
    }
  },

  /**
   * Full-text search. Throws LibraryError 'refused' with kiwix-serve's reason. A one-book
   * search that kiwix-serve refuses because the book holds several languages (fix list 35)
   * answers with title matches instead (`titlesOnly`).
   */
  async search(opts: LibrarySearchOptions): Promise<LibrarySearchPage> {
    const r = await getText(`${origin()}${KIWIX_PATH}search?${librarySearchQuery(opts)}`);
    if (r.ok && /<rss[\s>]/.test(r.body)) return parseSearchXml(r.body);
    if (r.status === 404 && !/<detail>/.test(r.body)) {
      throw new LibraryError('not-set-up', 'The library is not set up.');
    }
    const reason = parseKiwixError(r.body);
    if (opts.book && reason && isLanguageRefusal(reason)) {
      return titleMatches(opts.book, await this.suggest(opts.book, opts.pattern, opts.pageLength ?? LIBRARY_PAGE_LENGTH), opts.offset ?? 0);
    }
    throw new LibraryError('refused', reason ?? `The library refused the search (HTTP ${r.status}).`);
  },

  /** Title suggestions inside one book while typing. Empty on any failure. */
  async suggest(book: string, term: string, count = 8): Promise<LibrarySuggestion[]> {
    const q = new URLSearchParams({ content: book, term, count: String(count) });
    try {
      const res = await fetch(`${origin()}${KIWIX_PATH}suggest?${q}`, { credentials: 'omit' });
      if (!res.ok) return [];
      return parseSuggestions(await res.json());
    } catch {
      return [];
    }
  },
};

/** kiwix-serve's refusal for a search whose books don't share one language (D-78). */
export function isLanguageRefusal(reason: string): boolean {
  return /different languages/i.test(reason);
}

function titleMatches(book: string, suggestions: LibrarySuggestion[], offset: number): LibrarySearchPage {
  const results: LibrarySearchResult[] =
    offset > 0
      ? []
      : suggestions
          .filter((s) => s.kind === 'article' && s.path)
          .map((s) => ({ title: s.label, book, bookTitle: '', path: s.path as string, snippet: [] }));
  return { total: results.length, offset, results, titlesOnly: true };
}

/** Wikimedia sites whose offline copies kiwix names `{project}_{lang}_...`. */
const WIKI_PROJECTS = new Set([
  'wikipedia', 'wiktionary', 'wikibooks', 'wikiquote', 'wikisource', 'wikiversity', 'wikivoyage', 'wikinews',
]);

/**
 * The offline book (and article path) that holds a link to a live Wikimedia page, or null
 * when the library has no copy of that site. `en.wikipedia.org/wiki/Foo`, `en.m.wikipedia.org/wiki/Foo`
 * and `species.wikimedia.org/wiki/Foo` map to `wikipedia_en_*` / `wikispecies_en_*` books.
 * A main page (or an empty title) maps to the book's own main page (path ''). When several
 * copies exist (maxi, nopic, mini), the first in `books` order wins.
 */
export function localCopyOf(href: string, books: readonly LibraryBook[]): LibraryLocation | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase();
  let prefix: string | null = null;
  if (host === 'species.wikimedia.org') {
    prefix = 'wikispecies_en_';
  } else {
    const m = /^([a-z][a-z-]*)\.(?:m\.)?([a-z]+)\.org$/.exec(host);
    if (m && WIKI_PROJECTS.has(m[2] ?? '') && m[1] !== 'www') prefix = `${m[2]}_${m[1]}_`;
  }
  if (!prefix) return null;
  const book = books.find((b) => b.name.toLowerCase().startsWith(prefix));
  if (!book) return null;

  let title = '';
  if (url.pathname.startsWith('/wiki/')) {
    title = url.pathname.slice('/wiki/'.length);
  } else if (url.pathname === '/w/index.php') {
    const act = url.searchParams.get('action');
    if (act && act !== 'view') return null; // edit, history: only on the live site
    title = encodeURIComponent(url.searchParams.get('title') ?? '').replace(/%2F/gi, '/');
  } else if (url.pathname !== '/' && url.pathname !== '') {
    return null; // an edit page, a special tool: not in the offline copy
  }
  if (/^Main_Page$/i.test(decodeSafe(title))) title = '';
  return { book: book.name, path: title };
}

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
