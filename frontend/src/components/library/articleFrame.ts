// Web glue for the article frame (D-75). The frame is same origin (kiwix-serve behind the
// same front door), so Forge can reach into it: add the theme style sheet and take over
// link clicks. Book scripts are off unless the user trusts the book (bug audit 2026-12-09).
// Everything here is plain DOM so the tests can drive it with jsdom; the pure parts (link
// classification, the "online" tag, the sandbox and the stored choices' formats) live in
// the SDK and are shared with the phone's reader (M-45).
import {
  LIBRARY_THEME_STYLE_ID,
  ONLINE_ATTR,
  ONLINE_LINK_CSS,
  ONLINE_STYLE_ID,
  PAGE_COLOURS_KEY,
  SCRIPT_BOOKS_KEY,
  fontFamilies,
  isOnlineLink,
  parsePageColours,
  parseScriptBooks,
  serializeScriptBooks,
  withScriptBook,
  type PageColours,
} from '@forge/sdk';

/** Where the "Page colours" choice is kept on this device (AC-261). */
export { PAGE_COLOURS_KEY } from '@forge/sdk';

export function loadPageColours(): PageColours {
  try {
    return parsePageColours(localStorage.getItem(PAGE_COLOURS_KEY));
  } catch {
    return 'forge';
  }
}

export function savePageColours(v: PageColours): void {
  try {
    localStorage.setItem(PAGE_COLOURS_KEY, v);
  } catch {
    // storage blocked: the choice lasts until reload
  }
}

/** Add, update or (css null) remove Forge's style sheet in an article document. */
export function applyArticleStyle(doc: Document, css: string | null): void {
  const existing = doc.getElementById(LIBRARY_THEME_STYLE_ID);
  if (css == null) {
    existing?.remove();
    return;
  }
  const parent = doc.head ?? doc.documentElement;
  if (!parent) return; // nothing loaded yet; the frame's load event applies it
  const el = existing ?? doc.createElement('style');
  el.id = LIBRARY_THEME_STYLE_ID;
  if (el.textContent !== css) el.textContent = css;
  // Last in <head> (or the root) so it wins over the book's own sheets.
  parent.appendChild(el);
}

/**
 * The @font-face rules the parent page has for a font stack, with their URLs made absolute,
 * so the article can use the same self-hosted font files (F-33).
 */
export function fontFaceCss(stack: string, doc: Document = document): string {
  const wanted = new Set(fontFamilies(stack).map((f) => f.toLowerCase()));
  if (wanted.size === 0) return '';
  const out: string[] = [];
  for (const sheet of Array.from(doc.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue; // a cross-origin sheet
    }
    const base = sheet.href ?? doc.baseURI;
    for (const rule of Array.from(rules)) {
      if (!rule.cssText.startsWith('@font-face')) continue;
      const fam = (rule as CSSFontFaceRule).style?.getPropertyValue('font-family') ?? '';
      if (!wanted.has(fam.trim().replace(/^['"]|['"]$/g, '').toLowerCase())) continue;
      out.push(
        rule.cssText.replace(/url\((['"]?)([^'")]+)\1\)/g, (_m, q: string, u: string) => {
          if (/^(data:|blob:)/.test(u)) return `url(${q}${u}${q})`;
          try {
            return `url(${q}${new URL(u, base).href}${q})`;
          } catch {
            return `url(${q}${u}${q})`;
          }
        }),
      );
    }
  }
  return out.join('\n');
}

/**
 * Tag every link in the article that leaves the library and has no offline copy
 * (`hasLocalCopy`), and add the style sheet that shows the tag. Safe to call again after a
 * book's script adds links. Returns how many links are tagged.
 */
export function markOnlineLinks(doc: Document, origin: string, hasLocalCopy: (href: string) => boolean): number {
  if (!doc.getElementById(ONLINE_STYLE_ID)) {
    const parent = doc.head ?? doc.documentElement;
    if (parent) {
      const el = doc.createElement('style');
      el.id = ONLINE_STYLE_ID;
      el.textContent = ONLINE_LINK_CSS;
      parent.appendChild(el);
    }
  }
  let n = 0;
  for (const a of Array.from(doc.querySelectorAll<HTMLAnchorElement>('a[href]'))) {
    if (isOnlineLink(a.href, origin, hasLocalCopy)) {
      a.setAttribute(ONLINE_ATTR, '');
      n++;
    } else {
      a.removeAttribute(ONLINE_ATTR);
    }
  }
  return n;
}

/**
 * Forms in the article that would open a new tab or replace the Forge page (`target` _blank,
 * _top, _parent or a named window) submit inside the frame instead. Only same-site forms:
 * a form that posts to a real website is left alone. Returns how many forms were changed.
 */
export function keepFormsInFrame(doc: Document, origin: string): number {
  let n = 0;
  for (const form of Array.from(doc.forms)) {
    if (retargetForm(form, origin)) n++;
  }
  return n;
}

/** One form: see keepFormsInFrame. True when its target was changed. */
export function retargetForm(form: HTMLFormElement, origin: string): boolean {
  const target = (form.getAttribute('target') ?? '').trim().toLowerCase();
  if (!target || target === '_self') return false;
  let action: URL;
  try {
    action = new URL(form.action || form.ownerDocument.baseURI);
  } catch {
    return false;
  }
  if (action.origin !== origin) return false;
  form.setAttribute('target', '_self');
  return true;
}

/**
 * Replace the frame's `window.open` so a book's own scripts can't open new tabs or windows:
 * every call goes to `handle` with the absolute address. Returns null like a blocked popup.
 */
export function wrapWindowOpen(win: Window, handle: (href: string) => void): void {
  const opener = (url?: string | URL) => {
    if (url == null || url === '') return null;
    let href: string;
    try {
      href = new URL(String(url), win.document.baseURI).href;
    } catch {
      return null;
    }
    handle(href);
    return null;
  };
  try {
    Object.defineProperty(win, 'open', { value: opener, configurable: true, writable: true });
  } catch {
    (win as unknown as { open: typeof opener }).open = opener;
  }
}

/** The element an in-page `#hash` points to, or null when the article has none. */
export function anchorTarget(doc: Document, hash: string): Element | null {
  let id = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!id) return null;
  try {
    id = decodeURIComponent(id);
  } catch {
    // keep it raw
  }
  return doc.getElementById(id) ?? doc.getElementsByName(id)[0] ?? null;
}

export function loadScriptBooks(): Set<string> {
  try {
    return parseScriptBooks(localStorage.getItem(SCRIPT_BOOKS_KEY));
  } catch {
    return new Set();
  }
}

/** Turn a book's scripts on or off on this device. Returns the new set. */
export function saveScriptBook(book: string, on: boolean): Set<string> {
  const next = withScriptBook(loadScriptBooks(), book, on);
  try {
    localStorage.setItem(SCRIPT_BOOKS_KEY, serializeScriptBooks(next));
  } catch {
    // storage blocked: the choice lasts until reload
  }
  return next;
}
