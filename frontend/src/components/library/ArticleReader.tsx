import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ChevronLeft, Code, ExternalLink, Palette, X } from 'lucide-react';
import {
  FONTS,
  articleSandbox,
  classifyLink,
  isolatedArticleUrl,
  libraryApi,
  libraryArticleCss,
  libraryReaderRoute,
  localCopyOf,
  parseContentPath,
  resolveTheme,
  type LibraryBook,
  type LibraryLocation,
  type PageColours,
} from '@forge/sdk';
import { useTheme } from '../../context/ThemeContext.tsx';
import {
  anchorTarget,
  applyArticleStyle,
  loadScriptBooks,
  saveScriptBook,
  fontFaceCss,
  keepFormsInFrame,
  loadPageColours,
  markOnlineLinks,
  retargetForm,
  savePageColours,
  wrapWindowOpen,
} from './articleFrame.ts';
import { LibrarySearchBox } from './LibrarySearchBox.tsx';

interface Props {
  loc: LibraryLocation;
  book: LibraryBook | undefined;
  /** Every book, so links to live wiki sites can open the offline copy instead. */
  books?: readonly LibraryBook[];
}

/**
 * `/library/read/BOOK/PATH`: the article in a same-origin frame inside the Forge page
 * (AC-258..AC-261). The frame never adds browser history of its own: Forge takes over link
 * clicks and moves the frame with location.replace, so Back, reload and copied links all
 * follow the Forge address.
 */
export function ArticleReader({ loc, book, books = [] }: Props) {
  const navigate = useNavigate();
  const location = useLocation();
  const { resolvedTheme, palette, font } = useTheme();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [title, setTitle] = useState('');
  const [colours, setColours] = useState<PageColours>(loadPageColours);
  // A link to a live wiki page whose offline copy doesn't have that article.
  const [missing, setMissing] = useState<string | null>(null);

  // Book scripts run only for books trusted on this device, and never on Forge's origin
  // (audit S-04): on the games origin when the server has one, else in an opaque-origin frame.
  const [scriptBooks, setScriptBooks] = useState<Set<string>>(loadScriptBooks);
  const scriptsOn = scriptBooks.has(loc.book);
  // undefined while asking the server; null = no games origin set up.
  const [scriptsOrigin, setScriptsOrigin] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void libraryApi.scriptsOrigin().then((o) => {
      if (live) setScriptsOrigin(o);
    });
    return () => {
      live = false;
    };
  }, []);
  const isolated = scriptsOn && scriptsOrigin != null;

  const forgeTarget = libraryApi.contentUrl(loc) + location.hash;
  const onScriptsOrigin = (url: string) => (isolated ? isolatedArticleUrl(url, scriptsOrigin) : url);
  const target = onScriptsOrigin(forgeTarget);
  // The first address is the frame's src; later ones move the frame without a history entry.
  // Kept as the Forge-origin address, so a change of mode (below) moves it to the right origin.
  const [initialSrc, setInitialSrc] = useState(forgeTarget);
  const frameSrc = onScriptsOrigin(initialSrc);

  const css = useMemo(() => {
    if (colours === 'book') return null;
    const stack = FONTS[font].web;
    const faces = fontFaceCss(stack);
    return `${faces}\n${libraryArticleCss(resolveTheme(resolvedTheme, palette), resolvedTheme, stack)}`;
  }, [colours, font, palette, resolvedTheme]);

  // Kept in refs so the click listener added to each article sees the latest values.
  const locRef = useRef(loc);
  const cssRef = useRef(css);
  const booksRef = useRef(books);
  const observerRef = useRef<MutationObserver | null>(null);
  useEffect(() => {
    locRef.current = loc;
  }, [loc]);
  useEffect(() => {
    booksRef.current = books;
  }, [books]);
  useEffect(() => () => observerRef.current?.disconnect(), []);

  // AC-260/261: theme, font or "Page colours" change -> restyle the open article, no reload.
  useEffect(() => {
    cssRef.current = css;
    const doc = frameDoc(frameRef.current);
    if (doc) applyArticleStyle(doc, css);
  }, [css]);

  // A new Forge address (result picked, link clicked, Back) -> move the frame there.
  useEffect(() => {
    const frame = frameRef.current;
    const win = frame?.contentWindow;
    if (!frame || !win) return;
    try {
      const here = parseContentPath(win.location.href);
      const want = parseContentPath(target);
      if (here && want && here.book === want.book && here.path === want.path) return;
      if (win.location.href === 'about:blank' && frame.getAttribute('src') === target) return;
      win.location.replace(target);
    } catch {
      frame.src = target;
    }
  }, [target]);

  // A link that leaves the library: the offline copy when there is one (fix list 1), else the
  // live site in a new tab. Called straight from the click, so the new tab isn't blocked.
  const openOutside = useCallback(
    (href: string) => {
      const local = localCopyOf(href, booksRef.current);
      if (!local) {
        window.open(href, '_blank', 'noopener,noreferrer');
        return;
      }
      if (!local.path) {
        navigate(libraryReaderRoute(local));
        return;
      }
      void fetch(libraryApi.contentUrl(local), { method: 'HEAD' })
        .then((r) => {
          if (r.ok) navigate(libraryReaderRoute(local));
          else setMissing(href);
        })
        .catch(() => setMissing(href));
    },
    [navigate],
  );

  // Any address the article wants to go to, from a click or the book's own window.open.
  const go = useCallback(
    (href: string, win: Window | null): boolean => {
      const action = classifyLink(href, locRef.current, window.location.origin);
      switch (action.kind) {
        case 'ignore':
        case 'anchor':
          return false;
        case 'outside':
          openOutside(action.href);
          return true;
        case 'article':
          navigate(libraryReaderRoute(action.loc) + action.hash);
          return true;
        case 'frame':
          win?.location.replace(action.href);
          return true;
      }
    },
    [navigate, openOutside],
  );

  // On the frame's window in the capture phase, so it runs before the book's own click
  // handlers (website copies like FOSS Cooking open new tabs from their scripts).
  const onClick = useCallback(
    (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a) return;
      const action = classifyLink(a.href, locRef.current, window.location.origin);
      if (action.kind === 'anchor') {
        // Only scroll to an anchor the article has; hash-routed books handle their own.
        const el = anchorTarget(a.ownerDocument, action.hash);
        if (!el) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        el.scrollIntoView();
        return;
      }
      if (go(a.href, a.ownerDocument.defaultView)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    [go],
  );

  const onSubmit = useCallback((e: SubmitEvent) => {
    if (e.target instanceof HTMLFormElement || (e.target as Element | null)?.tagName === 'FORM') {
      retargetForm(e.target as HTMLFormElement, window.location.origin);
    }
  }, []);

  const onLoad = useCallback(() => {
    const frame = frameRef.current;
    const doc = frameDoc(frame);
    const win = frame?.contentWindow ?? null;
    if (!frame || !doc || !win) return;
    applyArticleStyle(doc, cssRef.current);
    win.addEventListener('click', onClick, true);
    win.addEventListener('submit', onSubmit, true);
    wrapWindowOpen(win, (href) => {
      go(href, win);
    });
    keepFormsInFrame(doc, window.location.origin);
    const origin = window.location.origin;
    const hasLocal = (href: string) => localCopyOf(href, booksRef.current) != null;
    markOnlineLinks(doc, origin, hasLocal);
    // Books that build their pages with scripts add links after load: tag those too.
    observerRef.current?.disconnect();
    if (doc.body && typeof MutationObserver !== 'undefined') {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const obs = new MutationObserver(() => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          markOnlineLinks(doc, origin, hasLocal);
          keepFormsInFrame(doc, origin);
        }, 300);
      });
      obs.observe(doc.body, { childList: true, subtree: true });
      observerRef.current = obs;
    }
    setTitle(doc.title || '');
    setMissing(null);
    // The book moved us (its main-page redirect, a script): follow it in the Forge address.
    const at = parseContentPath(win.location.href ?? '');
    const cur = locRef.current;
    if (at && (at.book !== cur.book || at.path !== cur.path)) {
      navigate(libraryReaderRoute(at), { replace: true });
    }
  }, [go, navigate, onClick, onSubmit]);

  function toggleScripts() {
    // A sandbox change only applies to a fresh frame: reload the current article in one.
    setInitialSrc(libraryApi.contentUrl(locRef.current) + window.location.hash);
    setScriptBooks(saveScriptBook(loc.book, !scriptsOn));
  }

  function setPageColours(next: PageColours) {
    setColours(next);
    savePageColours(next);
  }

  function back() {
    if (location.key !== 'default') navigate(-1);
    else navigate(book ? `/library/book/${encodeURIComponent(book.name)}` : '/library');
  }

  const bookTitle = book?.title ?? loc.book;
  return (
    <div className="flex flex-col h-full">
      <div
        className="flex flex-nowrap items-center gap-2 px-3 md:px-4 py-2 border-b border-border-default
                   bg-surface-secondary overflow-x-auto"
        role="toolbar"
        aria-label="Article tools"
      >
        <button
          type="button"
          onClick={back}
          className="flex-shrink-0 inline-flex items-center gap-1 px-3 py-1.5 rounded-full border border-border-default
                     text-sm text-text-secondary hover:text-text-primary hover:bg-surface-tertiary"
        >
          <ChevronLeft className="w-4 h-4" aria-hidden="true" />
          Back
        </button>
        <Link
          to="/library"
          className="flex-shrink-0 px-3 py-1.5 rounded-full border border-border-default text-sm text-text-secondary
                     hover:text-text-primary hover:bg-surface-tertiary"
        >
          Books
        </Link>
        <nav aria-label="Breadcrumb" className="min-w-0 flex-1 overflow-hidden flex items-center gap-1.5 text-sm">
          <Link
            to={`/library/book/${encodeURIComponent(loc.book)}`}
            className="text-text-secondary hover:text-text-primary truncate flex-shrink-0 max-w-[45%]"
          >
            {bookTitle}
          </Link>
          {title && title !== bookTitle && (
            <>
              <span className="text-text-muted" aria-hidden="true">/</span>
              <span className="text-text-primary font-medium truncate" aria-current="page">{title}</span>
            </>
          )}
        </nav>
        <div className="hidden sm:block w-56 flex-shrink-0">
          <LibrarySearchBox
            key={loc.book}
            initial=""
            placeholder="Search this book"
            suggestBook={loc.book}
            onSearch={(q) => navigate(`/library/book/${encodeURIComponent(loc.book)}?${new URLSearchParams({ q })}`)}
            onOpenSuggestion={(path) => navigate(libraryReaderRoute({ book: loc.book, path }))}
          />
        </div>
        <button
          type="button"
          aria-pressed={colours === 'book'}
          onClick={() => setPageColours(colours === 'book' ? 'forge' : 'book')}
          aria-label={`Page colours: ${colours === 'book' ? 'Book' : 'Forge'}`}
          title="Page colours: Forge theme or the book's own"
          className="flex-shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-border-default
                     text-sm text-text-secondary hover:text-text-primary hover:bg-surface-tertiary whitespace-nowrap"
        >
          <Palette className="w-4 h-4" aria-hidden="true" />
          <span className="hidden sm:inline">Page colours:</span> {colours === 'book' ? 'Book' : 'Forge'}
        </button>
        <button
          type="button"
          aria-pressed={scriptsOn}
          onClick={toggleScripts}
          aria-label={`Book scripts: ${scriptsOn ? 'On' : 'Off'}`}
          title={
            scriptsOn
              ? "This book's own scripts run, kept apart from Forge: the page shows in the book's own look and Forge can't restyle it or open its outside links."
              : "Off: the book's own scripts don't run. Turn on for books that need them (website copies)."
          }
          className="flex-shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-border-default
                     text-sm text-text-secondary hover:text-text-primary hover:bg-surface-tertiary whitespace-nowrap"
        >
          <Code className="w-4 h-4" aria-hidden="true" />
          <span className="hidden sm:inline">Scripts:</span> {scriptsOn ? 'On' : 'Off'}
        </button>
      </div>
      {missing && (
        <div
          role="status"
          className="flex items-center gap-2 px-3 md:px-4 py-2 border-b border-border-default bg-surface-tertiary text-sm"
        >
          <span className="flex-1 min-w-0 text-text-secondary">
            That page isn't in your offline copy.
          </span>
          <a
            href={missing}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => setMissing(null)}
            className="inline-flex items-center gap-1 px-3 py-1 rounded-full border border-border-default
                       text-text-secondary hover:text-text-primary hover:bg-surface-secondary whitespace-nowrap"
          >
            Open online <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
          </a>
          <button
            type="button"
            onClick={() => setMissing(null)}
            aria-label="Dismiss"
            className="p-1 rounded-full text-text-muted hover:text-text-primary"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}
      {scriptsOn && scriptsOrigin === undefined ? (
        // Asking where a scripts-on book may open; never load it on Forge's origin meanwhile.
        <div className="flex-1 w-full bg-surface-primary" aria-busy="true" />
      ) : (
        <iframe
          ref={frameRef}
          key={!scriptsOn ? 'no-scripts' : isolated ? 'scripts-isolated' : 'scripts-opaque'}
          src={frameSrc}
          sandbox={articleSandbox(scriptsOn, isolated)}
          title={title || bookTitle}
          onLoad={onLoad}
          className="flex-1 w-full border-0 bg-surface-primary"
        />
      )}
    </div>
  );
}

function frameDoc(frame: HTMLIFrameElement | null): Document | null {
  try {
    return frame?.contentDocument ?? null;
  } catch {
    return null;
  }
}
