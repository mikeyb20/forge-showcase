import { parseReaderRoute } from '@forge/sdk';

/**
 * A screen in the phone's Library stack (M-45), named the same way as the web routes
 * (`/library?q=`, `/library/book/NAME?q=`, `/library/read/BOOK/PATH`) so assistant replies
 * and web links open the in-app Library instead of the browser.
 */
export type LibraryNav =
  | { screen: 'LibraryHome'; params: { q?: string; lang?: string } }
  | { screen: 'LibraryBook'; params: { book: string; q?: string } }
  | { screen: 'LibraryArticle'; params: { book: string; path: string; hash?: string } };

function query(raw: string): URLSearchParams {
  // Parsed by hand: React Native's URLSearchParams shim throws on a bad escape and cuts a value at '='.
  const out = new URLSearchParams();
  for (const pair of raw.replace(/^\?/, '').split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const k = eq === -1 ? pair : pair.slice(0, eq);
    const v = eq === -1 ? '' : pair.slice(eq + 1);
    out.append(decode(k), decode(v));
  }
  return out;
}

function decode(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}

/** The Library screen for a web-style route, or null when the route isn't a Library one. */
export function parseLibraryRoute(path: string | null | undefined): LibraryNav | null {
  if (!path || !path.startsWith('/library')) return null;
  const hashAt = path.indexOf('#');
  const hash = hashAt === -1 ? '' : path.slice(hashAt);
  const noHash = hashAt === -1 ? path : path.slice(0, hashAt);
  const qAt = noHash.indexOf('?');
  const pathname = qAt === -1 ? noHash : noHash.slice(0, qAt);
  const params = query(qAt === -1 ? '' : noHash.slice(qAt));
  const q = params.get('q')?.trim() || undefined;

  if (pathname === '/library' || pathname === '/library/') {
    const lang = params.get('lang') || undefined;
    return { screen: 'LibraryHome', params: { ...(q ? { q } : {}), ...(lang ? { lang } : {}) } };
  }
  const book = /^\/library\/book\/([^/]+)\/?$/.exec(pathname);
  if (book) return { screen: 'LibraryBook', params: { book: decode(book[1] ?? ''), ...(q ? { q } : {}) } };
  const loc = parseReaderRoute(pathname);
  if (loc && loc.book) return { screen: 'LibraryArticle', params: { ...loc, ...(hash.length > 1 ? { hash } : {}) } };
  return null;
}
