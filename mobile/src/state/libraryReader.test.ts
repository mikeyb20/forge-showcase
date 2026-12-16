import { describe, expect, test, vi } from 'vitest';
import { LIBRARY_THEME_STYLE_ID, ONLINE_ATTR, ONLINE_STYLE_ID, type LibraryBook } from '@forge/sdk';
import {
  articleFontFaceCss,
  articleFontStack,
  buildArticleHtml,
  isHtmlReply,
  onlineLinks,
  parseReaderMessage,
  readerLocation,
  readerMayLoad,
  readerMode,
  readerNonce,
  readerPageUrl,
  readerScript,
  readerStep,
  scriptsOffPolicy,
  scriptsOriginUrl,
} from './libraryReader.ts';

const ORIGIN = 'https://forge.test';
const here = { book: 'wikipedia_en_all', path: 'A/Water' };

function book(name: string): LibraryBook {
  return {
    id: name, name, title: name, summary: '', language: 'eng', category: null,
    articleCount: null, sizeBytes: null, iconUrl: null,
  };
}
const books = [book('wikipedia_en_all'), book('foss_cooking_en')];
const ctx = (tapped: boolean) => ({ current: here, origin: ORIGIN, books, tapped });

describe('AC-266 readerStep: where a link in an article goes', () => {
  test('another article opens a new reader screen (Back returns here)', () => {
    expect(readerStep(`${ORIGIN}/kiwix/content/wikipedia_en_all/A/Filter#Use`, ctx(true))).toEqual({
      do: 'article',
      loc: { book: 'wikipedia_en_all', path: 'A/Filter' },
      hash: '#Use',
    });
  });

  test('an outside link opens the system browser only on a tap; otherwise it asks', () => {
    expect(readerStep('https://example.org/x', ctx(true))).toEqual({ do: 'browser', href: 'https://example.org/x' });
    expect(readerStep('https://example.org/x', ctx(false))).toEqual({ do: 'ask', href: 'https://example.org/x' });
    expect(readerStep('mailto:a@b.c', ctx(true))).toEqual({ do: 'browser', href: 'mailto:a@b.c' });
  });

  test('a live wiki page the library holds opens the offline copy instead', () => {
    expect(readerStep('https://en.wikipedia.org/wiki/Fever', ctx(true))).toEqual({
      do: 'article',
      loc: { book: 'wikipedia_en_all', path: 'Fever' },
      hash: '',
    });
  });

  test('other kiwix-serve pages load in place; same-page anchors, javascript: and odd schemes do nothing', () => {
    expect(readerStep(`${ORIGIN}/kiwix/search?pattern=x`, ctx(false))).toEqual({ do: 'load', url: `${ORIGIN}/kiwix/search?pattern=x` });
    expect(readerStep(`${ORIGIN}/kiwix/content/wikipedia_en_all/A/Water#Top`, ctx(true))).toEqual({ do: 'none' });
    expect(readerStep(`${ORIGIN}/kiwix/content/wikipedia_en_all/A/Water`, ctx(true))).toEqual({ do: 'none' });
    expect(readerStep('javascript:alert(1)', ctx(true))).toEqual({ do: 'none' });
    expect(readerStep('intent://x#Intent;end', ctx(true))).toEqual({ do: 'none' });
    expect(readerStep('data:text/html,hi', ctx(true))).toEqual({ do: 'none' });
  });
});

describe('readerMayLoad: what the web view follows by itself', () => {
  const page = `${ORIGIN}/kiwix/content/b/A/Water`;
  test('the page it was given, another anchor on it, sub-frames and about:blank', () => {
    expect(readerMayLoad(page, page, true)).toBe(true);
    expect(readerMayLoad(`${page}#x`, page, true)).toBe(true);
    expect(readerMayLoad('https://ads.example/', page, false)).toBe(true);
    expect(readerMayLoad('about:blank', page, true)).toBe(true);
  });
  test('any other top-level address goes through readerStep', () => {
    expect(readerMayLoad(`${ORIGIN}/kiwix/content/b/A/Other`, page, true)).toBe(false);
    expect(readerMayLoad('https://example.org/', page, true)).toBe(false);
    expect(readerMayLoad(page, null, true)).toBe(false);
  });
});

describe('buildArticleHtml: theme, Forge script and the Scripts switch', () => {
  const html = '<!doctype html><html><head><title>Water</title><link rel="stylesheet" href="s.css"><script>evil()</script></head><body><p>x</p></body></html>';

  test('scripts off: the policy comes first in <head>, so the book\'s scripts never run; Forge\'s script has the nonce', () => {
    const out = buildArticleHtml(html, { nonce: 'n1', scriptsOn: false, css: 'body{color:red}', hash: '' });
    const policy = out.indexOf(`content="${scriptsOffPolicy('n1')}"`);
    expect(policy).toBeGreaterThan(out.indexOf('<head>'));
    expect(policy).toBeLessThan(out.indexOf('<script>evil()'));
    expect(out).toContain('<script nonce="n1">');
    expect(scriptsOffPolicy('n1')).toBe("script-src 'nonce-n1'; object-src 'none'");
  });

  test('scripts on: no policy; the theme sheet is last in <head> so it wins over the book\'s', () => {
    const out = buildArticleHtml(html, { nonce: 'n1', scriptsOn: true, css: 'body{color:red}', hash: '' });
    expect(out).not.toContain('Content-Security-Policy');
    const theme = out.indexOf(`<style id="${LIBRARY_THEME_STYLE_ID}">body{color:red}</style>`);
    expect(theme).toBeGreaterThan(out.indexOf('s.css'));
    expect(out.indexOf('</head>')).toBe(theme + `<style id="${LIBRARY_THEME_STYLE_ID}">body{color:red}</style>`.length);
    expect(out).toContain(`<style id="${ONLINE_STYLE_ID}">`);
  });

  test('"Page colours: Book" adds no theme sheet', () => {
    expect(buildArticleHtml(html, { nonce: 'n', scriptsOn: false, css: null, hash: '' })).not.toContain(LIBRARY_THEME_STYLE_ID + '">');
  });

  test('pages without <head> or <html> still get Forge\'s parts first', () => {
    expect(buildArticleHtml('<html><body>x</body></html>', { nonce: 'n', scriptsOn: false, css: 'a{}', hash: '' }))
      .toMatch(/^<html><head><meta http-equiv="Content-Security-Policy"[\s\S]*<\/head><body>x/);
    expect(buildArticleHtml('<p>x</p>', { nonce: 'n', scriptsOn: true, css: 'a{}', hash: '' })).toMatch(/^<head><script nonce="n">/);
  });

  test('a theme sheet or hash cannot close the tags early', () => {
    const out = buildArticleHtml(html, { nonce: 'n', scriptsOn: false, css: 'a{content:"</style><script>x()</script>"}', hash: '#</script>' });
    expect(out).not.toContain('</style><script>x()');
    expect(out).not.toContain('#</script>');
  });
});

describe('parseReaderMessage: only Forge\'s own script is listened to', () => {
  test('known messages with the nonce', () => {
    expect(parseReaderMessage('{"nonce":"n","type":"tap","href":"https://x/"}', 'n')).toEqual({ type: 'tap', href: 'https://x/' });
    expect(parseReaderMessage('{"nonce":"n","type":"title","title":"Water"}', 'n')).toEqual({ type: 'title', title: 'Water' });
    expect(parseReaderMessage('{"nonce":"n","type":"links","hrefs":["a",1,"b"]}', 'n')).toEqual({ type: 'links', hrefs: ['a', 'b'] });
  });
  test('a wrong nonce, junk or an unknown type is dropped', () => {
    expect(parseReaderMessage('{"nonce":"x","type":"tap","href":"https://x/"}', 'n')).toBeNull();
    expect(parseReaderMessage('{"type":"tap","href":"https://x/"}', 'n')).toBeNull();
    expect(parseReaderMessage('not json', 'n')).toBeNull();
    expect(parseReaderMessage('{"nonce":"n","type":"open","href":"x"}', 'n')).toBeNull();
    expect(parseReaderMessage('null', 'n')).toBeNull();
  });
  test('nonces are long and not repeated', () => {
    const a = readerNonce();
    expect(a).toMatch(/^[0-9a-z]{24}$/);
    expect(readerNonce()).not.toBe(a);
  });
});

describe('Fix 1 online tag on the phone', () => {
  test('outside links without an offline copy are tagged', () => {
    expect(onlineLinks(['https://foss.cooking/r', 'https://en.wikipedia.org/wiki/Fever', `${ORIGIN}/kiwix/content/b/x`], ORIGIN, books))
      .toEqual(['https://foss.cooking/r']);
  });
});

describe('page address and replies', () => {
  test('the page address is where the redirects ended', () => {
    expect(readerPageUrl(`${ORIGIN}/kiwix/content/b`, `${ORIGIN}/kiwix/content/b/A/Main_Page`)).toBe(`${ORIGIN}/kiwix/content/b/A/Main_Page`);
    expect(readerPageUrl(`${ORIGIN}/kiwix/content/b`, '')).toBe(`${ORIGIN}/kiwix/content/b`);
    expect(readerLocation(`${ORIGIN}/kiwix/content/b/A/Main_Page`)).toEqual({ book: 'b', path: 'A/Main_Page' });
  });
  test('HTML replies are read as articles; images and PDFs show as they are', () => {
    expect(isHtmlReply('text/html; charset=utf-8')).toBe(true);
    expect(isHtmlReply(null)).toBe(true);
    expect(isHtmlReply('image/png')).toBe(false);
    expect(isHtmlReply('application/pdf')).toBe(false);
  });
});

describe('F-33 the picked font inside articles', () => {
  test('bundled font files travel as data URLs; the device font needs none', () => {
    const css = articleFontFaceCss([
      { weight: 400, base64: 'AAA', format: 'ttf' },
      { weight: 700, base64: 'BBB', format: 'otf' },
    ]);
    expect(css).toContain("url(data:font/ttf;base64,AAA) format('truetype')");
    expect(css).toContain("font-weight: 700");
    expect(css).toContain("url(data:font/otf;base64,BBB) format('opentype')");
    expect(articleFontStack(true, 'system-ui, sans-serif')).toBe("'ForgeArticle', system-ui, sans-serif");
    expect(articleFontStack(false, 'system-ui, sans-serif')).toBe('system-ui, sans-serif');
  });
});

// ─── Forge's script, run against a small fake page ─────────────────────────────────────

interface FakeEl {
  id: string;
  textContent: string;
  attrs: Record<string, string>;
  href?: string;
  origin?: string;
  pathname?: string;
  search?: string;
  hash?: string;
  parentNode: FakeEl | null;
  children: FakeEl[];
  appendChild(c: FakeEl): FakeEl;
  removeChild(c: FakeEl): void;
  setAttribute(k: string, v: string): void;
  removeAttribute(k: string): void;
  hasAttribute(k: string): boolean;
  closest(sel: string): FakeEl | null;
}

function el(extra: Partial<FakeEl> = {}): FakeEl {
  const e: FakeEl = {
    id: '', textContent: '', attrs: {}, parentNode: null, children: [],
    appendChild(c) {
      if (c.parentNode) c.parentNode.removeChild(c);
      c.parentNode = e;
      e.children.push(c);
      return c;
    },
    removeChild(c) {
      e.children = e.children.filter((x) => x !== c);
      c.parentNode = null;
    },
    setAttribute(k, v) { e.attrs[k] = v; },
    removeAttribute(k) { delete e.attrs[k]; },
    hasAttribute(k) { return k in e.attrs; },
    closest() { return e.href ? e : null; },
    ...extra,
  };
  return e;
}

function runScript(links: FakeEl[]) {
  const posted: Record<string, unknown>[] = [];
  const listeners: Record<string, (e: unknown) => void> = {};
  const head = el();
  const all = () => [...head.children];
  const doc = {
    readyState: 'complete',
    title: 'Water',
    head,
    documentElement: head,
    body: null,
    getElementById: (id: string) => all().find((c) => c.id === id) ?? null,
    getElementsByName: () => [],
    createElement: () => el(),
    querySelectorAll: () => links,
    addEventListener: vi.fn(),
  };
  const win = {
    ReactNativeWebView: { postMessage: (s: string) => posted.push(JSON.parse(s) as Record<string, unknown>) },
    addEventListener: (type: string, fn: (e: unknown) => void) => { listeners[type] = fn; },
  } as Record<string, unknown>;
  const location = { origin: ORIGIN, pathname: '/kiwix/content/b/A/Water', search: '' };
  new Function('window', 'document', 'location', readerScript('n1', ''))(win, doc, location);
  return { posted, listeners, head, win: win as { __forgeReader: { setCss(c: string | null): void; markOnline(l: string[]): void } } };
}

describe("Forge's script in the article", () => {
  const out = () => el({ href: 'https://foss.cooking/r', origin: 'https://foss.cooking', pathname: '/r', search: '', hash: '' });
  const anchor = () => el({ href: `${ORIGIN}/kiwix/content/b/A/Water#Top`, origin: ORIGIN, pathname: '/kiwix/content/b/A/Water', search: '', hash: '#Top' });
  const inside = () => el({ href: `${ORIGIN}/kiwix/content/b/A/Other`, origin: ORIGIN, pathname: '/kiwix/content/b/A/Other', search: '', hash: '' });

  test('reports the title and the outside links once loaded', () => {
    const { posted } = runScript([out(), inside(), out()]);
    expect(posted).toEqual([
      { type: 'title', title: 'Water', nonce: 'n1' },
      { type: 'links', hrefs: ['https://foss.cooking/r'], nonce: 'n1' },
    ]);
  });

  test('a real tap on a link is taken over; a same-page anchor scrolls as usual; a script\'s fake click is ignored', () => {
    const o = out();
    const a = anchor();
    const { posted, listeners } = runScript([o, a]);
    posted.length = 0;
    const tap = (target: FakeEl, isTrusted = true) => {
      const e = { isTrusted, button: 0, target, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() };
      listeners.click!(e);
      return e;
    };
    const t1 = tap(o);
    expect(t1.preventDefault).toHaveBeenCalled();
    expect(posted).toEqual([{ type: 'tap', href: 'https://foss.cooking/r', nonce: 'n1' }]);
    const t2 = tap(a);
    expect(t2.preventDefault).not.toHaveBeenCalled();
    const t3 = tap(o, false);
    expect(t3.preventDefault).not.toHaveBeenCalled();
    expect(posted).toHaveLength(1);
  });

  test('restyles without a reload and tags online links', () => {
    const o = out();
    const i = inside();
    const { head, win } = runScript([o, i]);
    win.__forgeReader.setCss('body{color:blue}');
    expect(head.children.find((c) => c.id === LIBRARY_THEME_STYLE_ID)?.textContent).toBe('body{color:blue}');
    win.__forgeReader.setCss(null);
    expect(head.children.find((c) => c.id === LIBRARY_THEME_STYLE_ID)).toBeUndefined();
    win.__forgeReader.markOnline(['https://foss.cooking/r']);
    expect(o.hasAttribute(ONLINE_ATTR)).toBe(true);
    expect(i.hasAttribute(ONLINE_ATTR)).toBe(false);
    expect(head.children.filter((c) => c.id === ONLINE_STYLE_ID)).toHaveLength(1);
  });
});

describe('S-04 phone: a book whose scripts run never opens on Forge\'s origin', () => {
  const GAMES = 'https://games.forge.test:8443';
  const content = `${ORIGIN}/kiwix/content/wikipedia_en_all/A/Water?x=1#Top`;

  test('Library: scripts-on book loads from the scripts origin (S-04)', () => {
    expect(readerMode(true, GAMES, content)).toEqual({
      mode: 'isolated',
      origin: GAMES,
      uri: `${GAMES}/kiwix/content/wikipedia_en_all/A/Water?x=1#Top`,
    });
    // Trailing slash on the origin, and an address already on it, stay one clean address.
    expect(scriptsOriginUrl(`${GAMES}/kiwix/content/b/A`, `${GAMES}/`)).toBe(`${GAMES}/kiwix/content/b/A`);
  });

  test('scripts off: Forge fetches the page and adds its parts, whatever the server has', () => {
    expect(readerMode(false, GAMES, content)).toEqual({ mode: 'forge' });
    expect(readerMode(false, null, content)).toEqual({ mode: 'forge' });
    expect(readerMode(false, undefined, content)).toEqual({ mode: 'forge' });
  });

  test('no games origin: the book stays scripts-off on Forge; while asking, nothing loads', () => {
    expect(readerMode(true, null, content)).toEqual({ mode: 'forge' });
    expect(readerMode(true, undefined, content)).toEqual({ mode: 'wait' });
  });

  test('readerMayLoad allows that origin only', () => {
    const page = `${GAMES}/kiwix/content/b/A/Water`;
    expect(readerMayLoad(page, page, true, GAMES)).toBe(true);
    expect(readerMayLoad(`${GAMES}/kiwix/content/b/A/Other#x`, page, true, GAMES)).toBe(true);
    expect(readerMayLoad(`${GAMES}/kiwix/search?pattern=x`, page, true, GAMES)).toBe(true);
    expect(readerMayLoad('about:blank', page, true, GAMES)).toBe(true);
    // Forge's own origin (where the signed-in user's session lives) and the internet: never.
    expect(readerMayLoad(`${ORIGIN}/kiwix/content/b/A/Water`, page, true, GAMES)).toBe(false);
    expect(readerMayLoad(`${ORIGIN}/api/v1/files`, page, true, GAMES)).toBe(false);
    expect(readerMayLoad('https://example.org/', page, true, GAMES)).toBe(false);
    expect(readerMayLoad('https://games.forge.test.evil.example/', page, true, GAMES)).toBe(false);
    expect(readerMayLoad('javascript:alert(1)', page, true, GAMES)).toBe(false);
  });
});
