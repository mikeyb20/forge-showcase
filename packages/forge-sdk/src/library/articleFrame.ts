// The pure half of the Library article reader (D-75, F-40), shared by the web page's frame
// and the phone's web view (M-45): link classification, the "online" tag, the book-scripts
// and page-colours choices, and the catalogue helpers both screens need. No DOM and no URL
// class: React Native's URL is a partial regex shim (it adds a "/" to paths and has no
// real parser), so addresses are split here by hand.
import { formatBytes } from '../core/byteSize';
import {
  DEFAULT_LIBRARY_LANG,
  bookLanguages,
  librarySearchBooks,
  parseContentPath,
  type LibraryBook,
  type LibraryLanguage,
  type LibraryLocation,
} from '../api/library';

// ─── Addresses ─────────────────────────────────────────────────────────────────────────

/** An absolute address in parts. `origin` is 'null' for schemes without a host (mailto:). */
export interface UrlParts {
  href: string;
  /** Lower case, with the colon: 'https:'. */
  protocol: string;
  origin: string;
  /** Host and port as written, lower case, default port dropped. */
  host: string;
  /** '/' when the address has a host and no path. */
  pathname: string;
  /** '?…' or ''. */
  search: string;
  /** '#…' or ''. */
  hash: string;
}

const DEFAULT_PORTS: Record<string, string> = { 'http:': '80', 'https:': '443', 'ws:': '80', 'wss:': '443' };

/**
 * Split an absolute address into its parts, or null when it has no scheme (a relative link,
 * junk). Addresses from a browser (`a.href`, a web view's request) are already normalised,
 * so this agrees with the URL class for them.
 */
export function splitUrl(href: string): UrlParts | null {
  const raw = href.trim();
  const m = /^([a-z][a-z0-9+.-]*):([\s\S]*)$/i.exec(raw);
  if (!m) return null;
  const protocol = `${(m[1] ?? '').toLowerCase()}:`;
  let rest = m[2] ?? '';
  const hashAt = rest.indexOf('#');
  const hash = hashAt === -1 ? '' : rest.slice(hashAt);
  if (hashAt !== -1) rest = rest.slice(0, hashAt);
  const queryAt = rest.indexOf('?');
  const search = queryAt === -1 ? '' : rest.slice(queryAt);
  if (queryAt !== -1) rest = rest.slice(0, queryAt);
  if (!rest.startsWith('//')) {
    return { href: raw, protocol, origin: 'null', host: '', pathname: rest, search, hash };
  }
  const afterSlashes = rest.slice(2);
  const slash = afterSlashes.indexOf('/');
  const authority = slash === -1 ? afterSlashes : afterSlashes.slice(0, slash);
  const pathname = slash === -1 ? '/' : afterSlashes.slice(slash);
  let host = authority.slice(authority.lastIndexOf('@') + 1).toLowerCase();
  const port = /:(\d+)$/.exec(host);
  if (port && DEFAULT_PORTS[protocol] === port[1]) host = host.slice(0, -port[0].length);
  if (!host) return null;
  return { href: raw, protocol, origin: `${protocol}//${host}`, host, pathname, search, hash };
}

/** The origin of an address ('https://box.example'), or '' when it has none. */
export function urlOrigin(href: string): string {
  const u = splitUrl(href);
  return u && u.origin !== 'null' ? u.origin : '';
}

// ─── Links inside an article (AC-259) ──────────────────────────────────────────────────

export type LinkAction =
  | { kind: 'article'; loc: LibraryLocation; hash: string }
  | { kind: 'anchor'; hash: string }
  | { kind: 'outside'; href: string }
  | { kind: 'frame'; href: string }
  | { kind: 'ignore' };

/**
 * What a click on a link inside an article should do (AC-259): another article opens in the
 * reader through the Forge address, an anchor on the same page just scrolls, and an outside
 * website leaves Forge (a new tab on web, the system browser on the phone). `origin` is the
 * Forge (and kiwix-serve) origin.
 */
export function classifyLink(href: string, current: LibraryLocation | null, origin: string): LinkAction {
  const url = splitUrl(href);
  if (!url) return { kind: 'ignore' };
  if (url.protocol === 'javascript:') return { kind: 'ignore' };
  if (url.protocol === 'mailto:' || url.protocol === 'tel:') return { kind: 'outside', href: url.href };
  if (url.origin !== origin) return { kind: 'outside', href: url.href };
  const loc = parseContentPath(url.pathname);
  if (!loc) return { kind: 'frame', href: url.href };
  if (current && loc.book === current.book && loc.path === current.path && url.hash) {
    return { kind: 'anchor', hash: url.hash };
  }
  return { kind: 'article', loc, hash: url.hash };
}

/**
 * True when a link leaves the library for a live website with no offline copy, so it gets
 * the "online" tag (fix list 1). `hasLocalCopy` says whether the library holds that page.
 */
export function isOnlineLink(href: string, origin: string, hasLocalCopy: (href: string) => boolean): boolean {
  const action = classifyLink(href, null, origin);
  return action.kind === 'outside' && /^https?:/i.test(action.href) && !hasLocalCopy(action.href);
}

/** id of the style sheet that shows the "online" tag. */
export const ONLINE_STYLE_ID = 'forge-library-online';
/** Attribute that marks a link as online. */
export const ONLINE_ATTR = 'data-forge-online';

/** The style sheet that tags links leaving the library, so an "online" link is never a surprise. */
export const ONLINE_LINK_CSS = `a[${ONLINE_ATTR}]::after {
  content: "online \\2197";
  display: inline-block;
  margin-left: 0.3em;
  padding: 0 0.35em;
  border: 1px solid currentColor;
  border-radius: 0.6em;
  font-size: 0.7em;
  line-height: 1.4;
  opacity: 0.7;
  vertical-align: 0.1em;
  text-decoration: none;
}`;

// ─── Fonts ─────────────────────────────────────────────────────────────────────────────

const GENERIC_FONTS = new Set(['serif', 'sans-serif', 'monospace', 'system-ui', 'cursive', 'fantasy', '-apple-system']);

/** The named families in a CSS font stack, without quotes and generic names. */
export function fontFamilies(stack: string): string[] {
  return stack
    .split(',')
    .map((f) => f.trim().replace(/^['"]|['"]$/g, ''))
    .filter((f) => f && !GENERIC_FONTS.has(f));
}

// ─── Choices kept per device (AC-261, bug audit 2026-12-09) ────────────────────────────

/** Where the "Page colours" choice is kept on a device (AC-261). */
export const PAGE_COLOURS_KEY = 'library-page-colours';
export type PageColours = 'forge' | 'book';

/** A stored page-colours value; anything but 'book' is Forge's colours. */
export function parsePageColours(raw: unknown): PageColours {
  return raw === 'book' ? 'book' : 'forge';
}

/** Books whose scripts this device runs (a JSON list of book names). */
export const SCRIPT_BOOKS_KEY = 'library-script-books';

/** The stored list of trusted books; junk is an empty set. */
export function parseScriptBooks(raw: string | null | undefined): Set<string> {
  try {
    const v: unknown = JSON.parse(raw ?? '[]');
    return new Set(Array.isArray(v) ? v.filter((b): b is string => typeof b === 'string') : []);
  } catch {
    return new Set();
  }
}

export function serializeScriptBooks(books: ReadonlySet<string>): string {
  return JSON.stringify([...books].sort());
}

/** A copy of the set with the book's scripts turned on or off. */
export function withScriptBook(books: ReadonlySet<string>, book: string, on: boolean): Set<string> {
  const next = new Set(books);
  if (on) next.add(book);
  else next.delete(book);
  return next;
}

/**
 * iframe sandbox for articles on web. With the book's scripts off the frame is on Forge's own
 * origin (kiwix-serve behind the same front door) and keeps allow-same-origin so Forge can
 * theme it and take over its links: nothing in it can run. With scripts on (audit S-04) the
 * book must not share Forge's origin, or its scripts could act as the signed-in user:
 * - `isolated` (the frame is on the games origin): allow-same-origin means that origin, so the
 *   book can still read its own files and storage there;
 * - otherwise no allow-same-origin: the frame gets an opaque origin of its own.
 * No sandbox ever allows top navigation or popups.
 */
export const ARTICLE_SANDBOX = 'allow-same-origin allow-forms allow-downloads';
/** Scripts on, frame on another origin than Forge's (the games origin). */
export const ARTICLE_SANDBOX_SCRIPTS = 'allow-same-origin allow-scripts allow-forms allow-downloads';
/** Scripts on, no other origin set up: an opaque origin, so never Forge's. */
export const ARTICLE_SANDBOX_SCRIPTS_OPAQUE = 'allow-scripts allow-forms allow-downloads';

export function articleSandbox(scriptsOn: boolean, isolated = false): string {
  if (!scriptsOn) return ARTICLE_SANDBOX;
  return isolated ? ARTICLE_SANDBOX_SCRIPTS : ARTICLE_SANDBOX_SCRIPTS_OPAQUE;
}

/**
 * The address of an article on another origin (the games origin), for a book whose scripts
 * run. `contentUrl` is the Forge-origin address; only its path and query move.
 */
export function isolatedArticleUrl(contentUrl: string, scriptsOrigin: string): string {
  const u = new URL(contentUrl, scriptsOrigin);
  return scriptsOrigin.replace(/\/+$/, '') + u.pathname + u.search + u.hash;
}

// ─── Catalogue helpers (web Library page and phone screens) ────────────────────────────

/**
 * Languages to offer: the catalogue's list, or one built from the books if that failed. Each
 * count is the number of books a search in that language covers (librarySearchBooks), so the
 * chip matches the search box: a book in several languages isn't searched with the
 * single-language books (P2: "English (77)" chip over "Search 76 English books").
 */
export function libraryLanguagesOf(books: readonly LibraryBook[], languages: readonly LibraryLanguage[]): LibraryLanguage[] {
  const searched = (l: LibraryLanguage): LibraryLanguage => {
    const n = librarySearchBooks(books, l.code).length;
    return n > 0 ? { ...l, count: n } : l;
  };
  if (languages.length) return languages.map(searched);
  const counts = new Map<string, number>();
  for (const b of books) {
    for (const code of bookLanguages(b)) counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  return [...counts]
    .map(([code, count]) => searched({ code, label: code, count }))
    .sort((a, b) => b.count - a.count);
}

/** English if the library has it (D-78), else the language with the most books. */
export function defaultLibraryLanguage(langs: readonly LibraryLanguage[]): string {
  if (langs.some((l) => l.code === DEFAULT_LIBRARY_LANG) || langs.length === 0) return DEFAULT_LIBRARY_LANG;
  return langs[0]?.code ?? DEFAULT_LIBRARY_LANG;
}

/** The small line under a book's name: its size when known, else its article count. */
export function libraryBookDetail(book: LibraryBook): string | null {
  if (book.sizeBytes != null) return formatBytes(book.sizeBytes);
  if (book.articleCount != null) return `${book.articleCount.toLocaleString()} articles`;
  return null;
}

/** What a library-wide search in one language covers (D-78, fix list 35). */
export interface LibrarySearchScope {
  /** Same-language books to search (`books.name`). */
  books: string[];
  /** Set when the scope is exactly one book: search it as a one-book search. */
  book: string | null;
  /** Books holding this language among others, left out (search them from their own page). */
  leftOut: LibraryBook[];
}

export function librarySearchScope(books: readonly LibraryBook[], lang: string): LibrarySearchScope {
  const picked = librarySearchBooks(books, lang);
  const leftOut = books.filter((b) => {
    const l = bookLanguages(b);
    return l.length > 1 && l.includes(lang) && !picked.includes(b.name);
  });
  return { books: picked, book: picked.length === 1 ? (picked[0] ?? null) : null, leftOut };
}
