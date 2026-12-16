// Pure logic behind the phone's Library article reader (M-45, AC-266). The screen fetches
// each article from kiwix-serve itself and hands the web view the HTML with Forge's parts
// added at the top of <head>:
//  - a Content-Security-Policy that lets only Forge's own script run while the book's
//    scripts are off (the same per-book Scripts switch as the web, default off),
//  - Forge's small script (nonce'd) that takes over link taps and reports outside links,
//  - the "online" tag style and the theme style sheet (the SDK's libraryArticleCss, last so
//    it wins over the book's sheets).
// Link decisions use the SDK's classifyLink, so web and phone agree.
import {
  LIBRARY_THEME_STYLE_ID,
  ONLINE_ATTR,
  ONLINE_LINK_CSS,
  ONLINE_STYLE_ID,
  classifyLink,
  isOnlineLink,
  localCopyOf,
  parseContentPath,
  splitUrl,
  urlOrigin,
  type LibraryBook,
  type LibraryLocation,
} from '@forge/sdk';

/** A random token for one reader screen: Forge's script carries it, the book's can't read it. */
export function readerNonce(random: () => number = Math.random): string {
  let s = '';
  while (s.length < 24) s += Math.floor(random() * 36).toString(36);
  return s;
}

/** JSON for a <script> body: never closes the tag early. */
function jsLiteral(v: unknown): string {
  return JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

/**
 * Forge's script inside an article (ES5, runs in the web view). Trusted taps on links that
 * leave the page post `{type:'tap', href}` and are cancelled; taps on an anchor of the same
 * page scroll as usual. After load it posts the page title and the outside links, then
 * again when the book's scripts add links. `window.__forgeReader` lets the app restyle the
 * page and tag online links without a reload.
 */
export function readerScript(nonce: string, hash: string): string {
  return `(function(){
var N=${jsLiteral(nonce)},H=${jsLiteral(hash)},TID=${jsLiteral(LIBRARY_THEME_STYLE_ID)},OID=${jsLiteral(ONLINE_STYLE_ID)},ATTR=${jsLiteral(ONLINE_ATTR)},OCSS=${jsLiteral(ONLINE_LINK_CSS)};
var bridge=window.ReactNativeWebView;
function post(m){m.nonce=N;try{bridge.postMessage(JSON.stringify(m));}catch(e){}}
function root(){return document.head||document.documentElement;}
function setCss(css){var el=document.getElementById(TID);if(css==null){if(el)el.parentNode.removeChild(el);return;}if(!el){el=document.createElement('style');el.id=TID;}if(el.textContent!==css)el.textContent=css;var r=root();if(r)r.appendChild(el);}
function markOnline(list){if(!document.getElementById(OID)){var s=document.createElement('style');s.id=OID;s.textContent=OCSS;var r=root();if(r)r.appendChild(s);}var on={};for(var i=0;i<list.length;i++)on[list[i]]=1;var as=document.querySelectorAll('a[href]');for(var j=0;j<as.length;j++){if(on[as[j].href])as[j].setAttribute(ATTR,'');else as[j].removeAttribute(ATTR);}}
var sent='';
function report(){var seen={},out=[],as=document.querySelectorAll('a[href]');for(var i=0;i<as.length;i++){var h=as[i].href;if(!/^https?:/i.test(h)||as[i].origin===location.origin||seen[h])continue;seen[h]=1;out.push(h);}var k=out.join('\\n');if(k===sent)return;sent=k;post({type:'links',hrefs:out});}
window.__forgeReader={setCss:setCss,markOnline:markOnline};
window.addEventListener('click',function(e){if(!e.isTrusted||e.button!==0)return;var t=e.target;var a=t&&t.closest?t.closest('a[href]'):null;if(!a)return;
if(a.origin===location.origin&&a.pathname===location.pathname&&a.search===location.search&&a.hash)return;
e.preventDefault();e.stopImmediatePropagation();post({type:'tap',href:a.href});},true);
function ready(){post({type:'title',title:document.title||''});
if(H){var id=H.charAt(0)==='#'?H.slice(1):H;try{id=decodeURIComponent(id);}catch(e){}var el=document.getElementById(id)||document.getElementsByName(id)[0];if(el&&el.scrollIntoView)el.scrollIntoView();}
report();if(window.MutationObserver&&document.body){var t;new MutationObserver(function(){clearTimeout(t);t=setTimeout(report,300);}).observe(document.body,{childList:true,subtree:true});}}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',ready);else ready();
})();`;
}

export interface ArticleHtmlOptions {
  nonce: string;
  /** Book scripts run (the book is trusted on this phone). */
  scriptsOn: boolean;
  /** Theme style sheet, or null for the book's own colours ("Page colours: Book"). */
  css: string | null;
  /** Anchor to scroll to once loaded ('' for none). */
  hash: string;
}

/** The policy that keeps the book's scripts (and inline handlers) off but lets Forge's run. */
export function scriptsOffPolicy(nonce: string): string {
  return `script-src 'nonce-${nonce}'; object-src 'none'`;
}

/** An article's HTML with Forge's parts added (see the top of this file). */
export function buildArticleHtml(html: string, opts: ArticleHtmlOptions): string {
  const top = [
    opts.scriptsOn ? '' : `<meta http-equiv="Content-Security-Policy" content="${scriptsOffPolicy(opts.nonce)}">`,
    `<script nonce="${opts.nonce}">${readerScript(opts.nonce, opts.hash)}</script>`,
    `<style id="${ONLINE_STYLE_ID}">${ONLINE_LINK_CSS}</style>`,
  ].join('');
  const theme = opts.css == null ? '' : `<style id="${LIBRARY_THEME_STYLE_ID}">${opts.css.replace(/<\//g, '<\\/')}</style>`;

  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (head) {
    const at = head.index + head[0].length;
    let out = html.slice(0, at) + top + html.slice(at);
    if (theme) {
      const close = out.search(/<\/head\s*>/i);
      out = close === -1 ? html.slice(0, at) + top + theme + html.slice(at) : out.slice(0, close) + theme + out.slice(close);
    }
    return out;
  }
  const htmlTag = /<html(\s[^>]*)?>/i.exec(html);
  if (htmlTag) {
    const at = htmlTag.index + htmlTag[0].length;
    return `${html.slice(0, at)}<head>${top}${theme}</head>${html.slice(at)}`;
  }
  return `<head>${top}${theme}</head>${html}`;
}

/** A message from Forge's script in the article; anything else (or another nonce) is null. */
export type ReaderMessage =
  | { type: 'tap'; href: string }
  | { type: 'links'; hrefs: string[] }
  | { type: 'title'; title: string };

export function parseReaderMessage(data: string, nonce: string): ReaderMessage | null {
  let v: unknown;
  try {
    v = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  if (o.nonce !== nonce) return null;
  if (o.type === 'tap' && typeof o.href === 'string') return { type: 'tap', href: o.href };
  if (o.type === 'title' && typeof o.title === 'string') return { type: 'title', title: o.title };
  if (o.type === 'links' && Array.isArray(o.hrefs)) {
    return { type: 'links', hrefs: o.hrefs.filter((h): h is string => typeof h === 'string').slice(0, 5000) };
  }
  return null;
}

/** The outside links in an article that get the "online" tag (no offline copy in the library). */
export function onlineLinks(hrefs: readonly string[], origin: string, books: readonly LibraryBook[]): string[] {
  return hrefs.filter((h) => isOnlineLink(h, origin, (x) => localCopyOf(x, books) != null));
}

/** What the reader does with an address the article wants to go to. */
export type ReaderStep =
  /** Another article (or the offline copy of a wiki page): a new reader screen, so Back returns here. */
  | { do: 'article'; loc: LibraryLocation; hash: string }
  /** Another kiwix-serve page that isn't an article: load it in this screen. */
  | { do: 'load'; url: string }
  /** Leave for the system browser: only ever for a tap on the link. */
  | { do: 'browser'; href: string }
  /** The page tried to go online without a tap: ask first. */
  | { do: 'ask'; href: string }
  | { do: 'none' };

export function readerStep(
  href: string,
  ctx: { current: LibraryLocation | null; origin: string; books: readonly LibraryBook[]; tapped: boolean },
): ReaderStep {
  const action = classifyLink(href, ctx.current, ctx.origin);
  switch (action.kind) {
    case 'ignore':
    case 'anchor':
      return { do: 'none' };
    case 'article': {
      const same = ctx.current && action.loc.book === ctx.current.book && action.loc.path === ctx.current.path;
      return same ? { do: 'none' } : { do: 'article', loc: action.loc, hash: action.hash };
    }
    case 'frame':
      return { do: 'load', url: action.href };
    case 'outside': {
      const local = localCopyOf(action.href, ctx.books);
      if (local) return { do: 'article', loc: local, hash: '' };
      const leaves = /^(https?|mailto|tel):/i.test(action.href);
      if (!leaves) return { do: 'none' };
      return ctx.tapped ? { do: 'browser', href: action.href } : { do: 'ask', href: action.href };
    }
  }
}

/**
 * Whether the web view may follow a navigation itself: the page it was just given, the same
 * page with another anchor (a book's own hash routing), sub-frames and about:blank. Every
 * other address goes through readerStep.
 */
export function readerMayLoad(
  url: string,
  pageUrl: string | null,
  isTopFrame: boolean,
  scriptsOrigin: string | null = null,
): boolean {
  if (!isTopFrame) return true;
  if (url === 'about:blank' || url.startsWith('about:srcdoc')) return true;
  // S-04: a scripts-on book is its own site on the scripts origin; it moves about there,
  // and every other address (Forge's own above all) goes through readerStep.
  if (scriptsOrigin) return /^https?:/i.test(url) && urlOrigin(url) === urlOrigin(scriptsOrigin);
  if (!pageUrl) return false;
  const strip = (u: string) => u.split('#')[0] ?? u;
  return strip(url) === strip(pageUrl);
}

/**
 * Audit S-04, D-130: how the reader shows a page.
 * - `forge`: the screen fetches the page and the web view gets it with Forge's parts added,
 *   on Forge's origin, and the book's own scripts never run there.
 * - `isolated`: the book's scripts are on and the server has a scripts (games) origin: the
 *   web view loads the page straight from that origin, without Forge's parts (as the web
 *   reader, PR 219), so the book's scripts can't act as the signed-in user.
 * - `wait`: scripts on, still asking the server for that origin: load nothing meanwhile.
 * Scripts on with no scripts origin set up is `forge`: the switch stays off (the screen says why).
 */
export type ReaderMode = { mode: 'forge' } | { mode: 'wait' } | { mode: 'isolated'; uri: string; origin: string };

export function readerMode(scriptsOn: boolean, scriptsOrigin: string | null | undefined, contentUrl: string): ReaderMode {
  if (!scriptsOn || scriptsOrigin === null) return { mode: 'forge' };
  if (scriptsOrigin === undefined) return { mode: 'wait' };
  return { mode: 'isolated', uri: scriptsOriginUrl(contentUrl, scriptsOrigin), origin: urlOrigin(scriptsOrigin) };
}

/**
 * The same kiwix-serve address on the scripts origin (path, query and anchor move). The SDK's
 * isolatedArticleUrl uses `new URL`, whose parts React Native doesn't fully implement.
 */
export function scriptsOriginUrl(contentUrl: string, scriptsOrigin: string): string {
  const u = splitUrl(contentUrl);
  const base = scriptsOrigin.replace(/\/+$/, '');
  return u ? base + u.pathname + u.search + u.hash : base + (contentUrl.startsWith('/') ? contentUrl : `/${contentUrl}`);
}

/** Address of the page the web view shows: where kiwix-serve's redirects ended. */
export function readerPageUrl(requested: string, final: string | null | undefined): string {
  return final && splitUrl(final) ? final : requested;
}

/** The article an address is, for the title bar and the next link's "same page" test. */
export function readerLocation(pageUrl: string): LibraryLocation | null {
  return parseContentPath(pageUrl);
}

/** True for a reply the reader shows as an article (HTML); other files show as they are. */
export function isHtmlReply(contentType: string | null | undefined): boolean {
  return !contentType || /text\/html|application\/xhtml\+xml/i.test(contentType);
}

/** One bundled font file, read as base64. */
export interface ArticleFontFace {
  weight: 400 | 700;
  base64: string;
  /** 'ttf' or 'otf'. */
  format: string;
}

/** Family name the article's @font-face rules use for the phone's picked font. */
export const ARTICLE_FONT_FAMILY = 'ForgeArticle';

/**
 * @font-face rules for the phone's bundled font (F-33), as data URLs: an article page can't
 * load the app's own font files, so they travel inside the style sheet.
 */
export function articleFontFaceCss(faces: readonly ArticleFontFace[]): string {
  return faces
    .map((f) => {
      const type = f.format === 'otf' ? 'opentype' : 'truetype';
      const mime = f.format === 'otf' ? 'font/otf' : 'font/ttf';
      return `@font-face { font-family: '${ARTICLE_FONT_FAMILY}'; font-weight: ${f.weight}; font-style: normal; src: url(data:${mime};base64,${f.base64}) format('${type}'); }`;
    })
    .join('\n');
}

/** The font stack an article uses: the bundled font first when it loaded, then the device's. */
export function articleFontStack(hasFaces: boolean, fallback: string): string {
  return hasFaces ? `'${ARTICLE_FONT_FAMILY}', ${fallback}` : fallback;
}
