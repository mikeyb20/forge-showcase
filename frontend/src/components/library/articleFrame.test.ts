import { describe, expect, test } from 'vitest';
import {
  LIBRARY_THEME_STYLE_ID,
  ONLINE_ATTR,
  ONLINE_STYLE_ID,
  PAGE_COLOURS_KEY,
  SCRIPT_BOOKS_KEY,
} from '@forge/sdk';
import {
  anchorTarget,
  applyArticleStyle,
  keepFormsInFrame,
  loadPageColours,
  loadScriptBooks,
  markOnlineLinks,
  saveScriptBook,
  savePageColours,
  wrapWindowOpen,
  fontFaceCss,
} from './articleFrame.ts';

// classifyLink, the sandbox strings and the stored formats moved to the SDK with their tests
// (packages/forge-sdk/src/library/articleFrame.test.ts); the DOM glue is tested here.

const ORIGIN = 'https://box.example';

describe('AC-260 applyArticleStyle', () => {
  test('adds the theme sheet last in the head, updates it in place, and removes it', () => {
    const doc = document.implementation.createHTMLDocument('a');
    doc.head.appendChild(doc.createElement('link'));
    applyArticleStyle(doc, 'body{color:red}');
    const el = doc.getElementById(LIBRARY_THEME_STYLE_ID)!;
    expect(el.textContent).toBe('body{color:red}');
    expect(doc.head.lastElementChild).toBe(el);

    applyArticleStyle(doc, 'body{color:blue}');
    expect(doc.querySelectorAll(`#${LIBRARY_THEME_STYLE_ID}`)).toHaveLength(1);
    expect(doc.getElementById(LIBRARY_THEME_STYLE_ID)!.textContent).toBe('body{color:blue}');

    // AC-261 "Book": the article's own colours.
    applyArticleStyle(doc, null);
    expect(doc.getElementById(LIBRARY_THEME_STYLE_ID)).toBeNull();
  });
});

describe('F-33 fontFaceCss', () => {
  // jsdom's CSSOM drops `src` from @font-face, so the sheets are stand-ins shaped like the
  // browser's (the real browser run is in the PR's screenshots).
  const face = (family: string, src: string) => ({
    cssText: `@font-face { font-family: "${family}"; src: url("${src}") format("woff2"); }`,
    style: { getPropertyValue: (p: string) => (p === 'font-family' ? `"${family}"` : '') },
  });
  const doc = (rules: unknown[], href: string | null = 'https://box.example/assets/index.css') =>
    ({ baseURI: 'https://box.example/library', styleSheets: [{ href, cssRules: rules }] }) as unknown as Document;

  test('copies the parent page\'s @font-face rules for the chosen font, with absolute URLs', () => {
    const css = fontFaceCss("'Lexend Variable', Lexend, system-ui, sans-serif", doc([
      face('Lexend Variable', './lexend.woff2'),
      face('Inter Variable', '/assets/inter.woff2'),
      { cssText: 'body { color: red; }', style: { getPropertyValue: () => '' } },
    ]));
    expect(css).toContain('url("https://box.example/assets/lexend.woff2")');
    expect(css).not.toContain('inter');
    expect(css).not.toContain('color: red');
  });

  test('skips sheets it may not read', () => {
    const blocked = { baseURI: 'x', styleSheets: [{ href: null, get cssRules(): never { throw new Error('cross-origin'); } }] };
    expect(fontFaceCss('Inter', blocked as unknown as Document)).toBe('');
  });

  test('the device font needs no faces', () => {
    expect(fontFaceCss("system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif")).toBe('');
  });
});

describe('AC-261 page colours choice', () => {
  test('defaults to Forge and is remembered on this device', () => {
    localStorage.removeItem(PAGE_COLOURS_KEY);
    expect(loadPageColours()).toBe('forge');
    savePageColours('book');
    expect(localStorage.getItem(PAGE_COLOURS_KEY)).toBe('book');
    expect(loadPageColours()).toBe('book');
    savePageColours('forge');
    expect(loadPageColours()).toBe('forge');
  });
});

describe('Fix 1 keeping books inside Forge', () => {
  function articleDoc(html: string): Document {
    const doc = document.implementation.createHTMLDocument('a');
    doc.body.innerHTML = html;
    return doc;
  }

  test('links that leave the library get the "online" tag; library and local-copy links do not', () => {
    const doc = articleDoc(`
      <a id="in" href="${ORIGIN}/kiwix/content/b/Page">in</a>
      <a id="out" href="https://foss.cooking/recipe">out</a>
      <a id="wiki" href="https://en.wikipedia.org/wiki/Fever">wiki</a>
      <a id="mail" href="mailto:a@b.c">mail</a>`);
    const n = markOnlineLinks(doc, ORIGIN, (h) => h.includes('wikipedia'));
    expect(n).toBe(1);
    expect(doc.getElementById('out')!.hasAttribute(ONLINE_ATTR)).toBe(true);
    expect(doc.getElementById('in')!.hasAttribute(ONLINE_ATTR)).toBe(false);
    expect(doc.getElementById('wiki')!.hasAttribute(ONLINE_ATTR)).toBe(false);
    expect(doc.getElementById('mail')!.hasAttribute(ONLINE_ATTR)).toBe(false);
    expect(doc.getElementById(ONLINE_STYLE_ID)).not.toBeNull();
    markOnlineLinks(doc, ORIGIN, () => false);
    expect(doc.querySelectorAll(`#${ONLINE_STYLE_ID}`)).toHaveLength(1);
  });

  test('same-site forms that would open a new tab submit inside the frame; outside forms are left alone', () => {
    const doc = articleDoc(`
      <form id="a" action="${ORIGIN}/kiwix/search" target="_blank"></form>
      <form id="b" action="${ORIGIN}/kiwix/search" target="_top"></form>
      <form id="c" action="https://example.com/s" target="_blank"></form>
      <form id="d" action="${ORIGIN}/kiwix/search"></form>`);
    expect(keepFormsInFrame(doc, ORIGIN)).toBe(2);
    expect(doc.getElementById('a')!.getAttribute('target')).toBe('_self');
    expect(doc.getElementById('b')!.getAttribute('target')).toBe('_self');
    expect(doc.getElementById('c')!.getAttribute('target')).toBe('_blank');
    expect(doc.getElementById('d')!.hasAttribute('target')).toBe(false);
  });

  test("the book's window.open is replaced: calls hand Forge the absolute address and open nothing", () => {
    const seen: string[] = [];
    const fakeWin = { document: { baseURI: `${ORIGIN}/kiwix/content/b/dir/page` } } as unknown as Window;
    wrapWindowOpen(fakeWin, (h) => seen.push(h));
    expect(fakeWin.open('other', '_blank')).toBeNull();
    expect(fakeWin.open('https://example.com/x')).toBeNull();
    expect(fakeWin.open()).toBeNull();
    expect(seen).toEqual([`${ORIGIN}/kiwix/content/b/dir/other`, 'https://example.com/x']);
  });

  test('an anchor scrolls only when the article has it', () => {
    const doc = articleDoc('<h2 id="Signs">Signs</h2><a name="old"></a>');
    expect(anchorTarget(doc, '#Signs')?.tagName).toBe('H2');
    expect(anchorTarget(doc, '#old')?.tagName).toBe('A');
    expect(anchorTarget(doc, '#/recipes/soup')).toBeNull();
    expect(anchorTarget(doc, '#')).toBeNull();
  });

  test('book scripts are off unless the book is trusted on this device', () => {
    localStorage.removeItem(SCRIPT_BOOKS_KEY);
    expect(loadScriptBooks().has('foss_cooking')).toBe(false);
    expect(saveScriptBook('foss_cooking', true).has('foss_cooking')).toBe(true);
    expect(loadScriptBooks().has('foss_cooking')).toBe(true);
    expect(saveScriptBook('foss_cooking', false).has('foss_cooking')).toBe(false);
    localStorage.setItem(SCRIPT_BOOKS_KEY, '{bad json');
    expect(loadScriptBooks().size).toBe(0);
  });
});
