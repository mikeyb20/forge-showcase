import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import type {
  ShouldStartLoadRequest,
  WebViewNavigation,
  WebViewOpenWindowEvent,
} from 'react-native-webview/lib/WebViewTypes';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons } from '@expo/vector-icons';
import {
  PAGE_COLOURS_KEY,
  SCRIPT_BOOKS_KEY,
  libraryApi,
  libraryArticleCss,
  parsePageColours,
  parseScriptBooks,
  serializeScriptBooks,
  splitUrl,
  urlOrigin,
  withScriptBook,
  type LibraryLocation,
  type PageColours,
} from '@forge/sdk';
import { useLibraryBooks } from '../components/library/LibraryCatalog.tsx';
import { Button } from '../components/ui/Button.tsx';
import { EmptyState } from '../components/ui/EmptyState.tsx';
import {
  buildArticleHtml,
  isHtmlReply,
  onlineLinks,
  parseReaderMessage,
  readerLocation,
  readerMayLoad,
  readerMode,
  readerNonce,
  readerPageUrl,
  readerStep,
  type ReaderStep,
} from '../state/libraryReader.ts';
import { padForClip } from '../state/textPad.ts';
import { useArticleFont } from '../theme/articleFont.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import { useThemePreference } from '../theme/useThemePreference.ts';
import type { LibraryArticleScreenProps } from '../navigation/types.ts';
import { ALLOW_HTTP } from '../config/network.ts';

type Page =
  | { status: 'loading' }
  | { status: 'html'; raw: string; pageUrl: string }
  /** Not HTML (an image, a PDF): the web view shows it as it is. */
  | { status: 'file'; pageUrl: string }
  | { status: 'error'; message: string };

/** The device's choices, read once before the first article loads. */
function useReaderPrefs() {
  const [ready, setReady] = useState(false);
  const [colours, setColours] = useState<PageColours>('forge');
  const [scriptBooks, setScriptBooks] = useState<Set<string>>(new Set());
  useEffect(() => {
    let live = true;
    void Promise.all([
      AsyncStorage.getItem(PAGE_COLOURS_KEY).catch(() => null),
      AsyncStorage.getItem(SCRIPT_BOOKS_KEY).catch(() => null),
    ]).then(([c, s]) => {
      if (!live) return;
      setColours(parsePageColours(c));
      setScriptBooks(parseScriptBooks(s));
      setReady(true);
    });
    return () => {
      live = false;
    };
  }, []);
  const saveColours = useCallback((v: PageColours) => {
    setColours(v);
    void AsyncStorage.setItem(PAGE_COLOURS_KEY, v).catch(() => undefined);
  }, []);
  const saveScripts = useCallback((book: string, on: boolean) => {
    setScriptBooks((prev) => {
      const next = withScriptBook(prev, book, on);
      void AsyncStorage.setItem(SCRIPT_BOOKS_KEY, serializeScriptBooks(next)).catch(() => undefined);
      return next;
    });
  }, []);
  return { ready, colours, saveColours, scriptBooks, saveScripts };
}

/**
 * Audit S-04: where a book whose scripts run may open (the games origin), asked once per
 * screen. undefined while asking; null when the server has none set up.
 */
function useScriptsOrigin(): string | null | undefined {
  const [origin, setOrigin] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void libraryApi.scriptsOrigin().then((o) => {
      if (live) setOrigin(o);
    });
    return () => {
      live = false;
    };
  }, []);
  return origin;
}

/**
 * An article in an in-app web view (AC-266): Forge theme colours and font, other articles
 * open as new screens (Back returns to the results), outside links are tagged "online" and
 * open in the system browser only when tapped, and the per-book Scripts switch is off by
 * default like the web (D-75 bug audit). A book whose scripts are on opens straight from
 * the games origin, never Forge's (S-04, D-130). See state/libraryReader.ts for how.
 */
export function LibraryArticleScreen({ navigation, route }: LibraryArticleScreenProps) {
  const { book, path, hash = '' } = route.params;
  const t = useTheme();
  const styles = useStyles();
  const { mode, fontName } = useThemePreference();
  const books = useLibraryBooks();
  const prefs = useReaderPrefs();
  const scriptsOrigin = useScriptsOrigin();
  const font = useArticleFont(fontName);
  const webRef = useRef<WebView>(null);
  const nonce = useMemo(() => readerNonce(), []);
  const origin = useMemo(() => urlOrigin(libraryApi.url()), []);

  const [url, setUrl] = useState(() => libraryApi.contentUrl({ book, path }));
  const [page, setPage] = useState<Page>({ status: 'loading' });
  const [title, setTitle] = useState('');
  const [ask, setAsk] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Scripts on, server without a games origin: the switch stays off and says why.
  const [noOriginNote, setNoOriginNote] = useState(false);
  // Scripts on: the page the book's own site is showing (its links move it in place).
  const [isoPage, setIsoPage] = useState<string | null>(null);

  const scriptsWanted = prefs.scriptBooks.has(book);
  const reader = readerMode(scriptsWanted, scriptsOrigin, url);
  const scriptsOn = reader.mode === 'isolated';
  const isoOrigin = reader.mode === 'isolated' ? reader.origin : null;
  const isoUri = reader.mode === 'isolated' ? reader.uri : null;
  const css = useMemo(
    () => (prefs.colours === 'book' ? null : `${font.faces}\n${libraryArticleCss(t, mode, font.stack)}`),
    [prefs.colours, font.faces, font.stack, t, mode],
  );

  const pageUrl = isoOrigin ? isoPage : page.status === 'html' || page.status === 'file' ? page.pageUrl : null;
  const pageLoc: LibraryLocation = (pageUrl ? readerLocation(pageUrl) : null) ?? { book, path };

  // Kept in refs for the web view's callbacks.
  const live = useRef({ pageUrl, pageLoc, books, css, isoOrigin });
  live.current = { pageUrl, pageLoc, books, css, isoOrigin };

  // Fetch the article: the web view gets its HTML with Forge's parts added. Not for a
  // scripts-on book (the web view loads it from the games origin itself) or while asking.
  const fetchForge = reader.mode === 'forge';
  useEffect(() => {
    if (!fetchForge) return;
    let alive = true;
    setPage({ status: 'loading' });
    (async () => {
      try {
        const res = await fetch(url, { credentials: 'omit' });
        const finalUrl = readerPageUrl(url, res.url);
        if (!res.ok) {
          const message = res.status === 404 ? 'This page is not in the book.' : `The library answered HTTP ${res.status}.`;
          if (alive) setPage({ status: 'error', message });
          return;
        }
        if (!isHtmlReply(res.headers.get('content-type'))) {
          if (alive) setPage({ status: 'file', pageUrl: finalUrl });
          return;
        }
        const raw = await res.text();
        if (alive) setPage({ status: 'html', raw, pageUrl: finalUrl });
      } catch {
        if (alive) setPage({ status: 'error', message: 'The library did not answer.' });
      }
    })();
    return () => {
      alive = false;
    };
  }, [url, attempt, fetchForge]);

  // Built once per page and Scripts setting; theme and font changes restyle without a reload.
  // On Forge's origin the book's scripts never run (S-04): scriptsOn is always false there.
  const source = useMemo(() => {
    if (isoUri) return { uri: isoUri };
    if (page.status === 'html') {
      return {
        html: buildArticleHtml(page.raw, { nonce, scriptsOn: false, css: live.current.css, hash }),
        baseUrl: page.pageUrl,
      };
    }
    if (page.status === 'file') return { uri: page.pageUrl };
    return null;
  }, [isoUri, page, nonce, hash]);

  useEffect(() => {
    if (isoOrigin) return; // nothing of Forge's goes into a scripts-on book's page
    webRef.current?.injectJavaScript(
      `window.__forgeReader&&window.__forgeReader.setCss(${JSON.stringify(css).replace(/</g, '\\u003c')});true;`,
    );
  }, [css, isoOrigin]);

  useEffect(() => {
    const bookTitle = books.find((b) => b.name === pageLoc.book)?.title ?? pageLoc.book;
    navigation.setOptions({ title: title || bookTitle });
  }, [navigation, title, books, pageLoc.book]);

  const act = useCallback(
    (step: ReaderStep) => {
      switch (step.do) {
        case 'article':
          navigation.push('LibraryArticle', {
            book: step.loc.book,
            path: step.loc.path,
            ...(step.hash ? { hash: step.hash } : {}),
          });
          return;
        case 'load':
          setTitle('');
          setUrl(step.url);
          return;
        case 'browser':
          void Linking.openURL(step.href).catch(() => setAsk(step.href));
          return;
        case 'ask':
          setAsk(step.href);
          return;
        case 'none':
          return;
      }
    },
    [navigation],
  );

  // Reads refs only, so the callbacks below needn't change with it.
  const ctx = (tapped: boolean) => ({ current: live.current.pageLoc, origin, books: live.current.books, tapped });

  const onMessage = useCallback(
    (e: WebViewMessageEvent) => {
      if (live.current.isoOrigin) return; // the book's own scripts: not listened to
      const msg = parseReaderMessage(e.nativeEvent.data, nonce);
      if (!msg) return;
      switch (msg.type) {
        case 'tap':
          act(readerStep(msg.href, ctx(true)));
          return;
        case 'title':
          setTitle(msg.title.trim());
          return;
        case 'links': {
          const online = onlineLinks(msg.hrefs, origin, live.current.books);
          webRef.current?.injectJavaScript(
            `window.__forgeReader&&window.__forgeReader.markOnline(${JSON.stringify(online).replace(/</g, '\\u003c')});true;`,
          );
          return;
        }
      }
    },
    [act, nonce, origin],
  );

  const onShouldStart = useCallback(
    (req: ShouldStartLoadRequest) => {
      if (readerMayLoad(req.url, live.current.pageUrl, req.isTopFrame ?? true, live.current.isoOrigin)) return true;
      act(readerStep(req.url, ctx(false)));
      return false;
    },
    [act, origin],
  );

  const onOpenWindow = useCallback(
    (e: WebViewOpenWindowEvent) => act(readerStep(e.nativeEvent.targetUrl, ctx(false))),
    [act, origin],
  );

  // Scripts on: the title bar and "Search book" follow the book's own site.
  const onNavChange = useCallback((nav: WebViewNavigation) => {
    if (!live.current.isoOrigin) return;
    setIsoPage(nav.url);
    if (nav.title && !/^https?:/i.test(nav.title)) setTitle(nav.title.trim());
  }, []);

  function toggleScripts() {
    if (scriptsWanted) {
      prefs.saveScripts(book, false);
      setNoOriginNote(false);
      return;
    }
    if (scriptsOrigin === null) {
      setNoOriginNote(true);
      return;
    }
    Alert.alert(
      "Turn on this book's scripts?",
      "Its own scripts will run and could act as you. Turn them on only for books that need them (website copies) and that you trust.",
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Turn on', onPress: () => prefs.saveScripts(book, true) },
      ],
    );
  }

  const askHost = ask ? splitUrl(ask)?.host || ask : '';
  const showNoOrigin = scriptsOrigin === null && (noOriginNote || scriptsWanted);
  return (
    <View style={styles.container}>
      <View style={styles.toolbar} accessibilityRole="toolbar">
        <ToolButton
          icon="color-palette-outline"
          label={`Colours: ${prefs.colours === 'book' ? 'Book' : 'Forge'}`}
          hint="Page colours: Forge theme or the book's own"
          onPress={() => prefs.saveColours(prefs.colours === 'book' ? 'forge' : 'book')}
        />
        <ToolButton
          icon="code-slash-outline"
          label={`Scripts: ${scriptsOn ? 'On' : 'Off'}`}
          hint="The book's own scripts"
          onPress={toggleScripts}
        />
        <ToolButton
          icon="search"
          label="Search book"
          hint="Search this book"
          onPress={() => navigation.navigate('LibraryBook', { book: pageLoc.book })}
        />
      </View>
      {showNoOrigin && (
        <View style={styles.ask} accessibilityRole="alert">
          <Text style={styles.askText} numberOfLines={2}>
            {padForClip("Scripts stay off: this server has no separate address for books' scripts.")}
          </Text>
          <Pressable
            onPress={() => {
              setNoOriginNote(false);
              // Saved as on before this server said it has no games origin: it is off here.
              if (scriptsWanted) prefs.saveScripts(book, false);
            }}
            hitSlop={8}
            accessibilityLabel="Dismiss"
          >
            <Ionicons name="close" size={18} color={t.textMuted} />
          </Pressable>
        </View>
      )}
      {ask && (
        <View style={styles.ask} accessibilityRole="alert">
          <Text style={styles.askText} numberOfLines={2}>
            {padForClip(`This page wants to open ${askHost} (online).`)}
          </Text>
          <Pressable
            onPress={() => {
              const href = ask;
              setAsk(null);
              void Linking.openURL(href).catch(() => undefined);
            }}
            style={styles.askButton}
            accessibilityRole="button"
          >
            <Text style={styles.askLink}>{padForClip('Open in browser')}</Text>
          </Pressable>
          <Pressable onPress={() => setAsk(null)} hitSlop={8} accessibilityLabel="Dismiss">
            <Ionicons name="close" size={18} color={t.textMuted} />
          </Pressable>
        </View>
      )}
      {!isoUri && page.status === 'error' ? (
        <View style={styles.center}>
          <EmptyState
            title="Couldn't open this page"
            description={page.message}
            action={<Button label="Try again" onPress={() => setAttempt((n) => n + 1)} />}
          />
        </View>
      ) : !source || !prefs.ready ? (
        <View style={styles.center}>
          <ActivityIndicator color={t.accent} />
        </View>
      ) : (
        <WebView
          // A new Scripts setting needs a fresh page (its policy is set when the page loads).
          key={scriptsOn ? 'scripts-isolated' : 'no-scripts'}
          ref={webRef}
          source={source}
          originWhitelist={ALLOW_HTTP ? ['http://*', 'https://*', 'about:*'] : ['https://*', 'about:*']}
          onMessage={onMessage}
          onShouldStartLoadWithRequest={onShouldStart}
          onOpenWindow={onOpenWindow}
          onNavigationStateChange={onNavChange}
          setSupportMultipleWindows={false}
          javaScriptCanOpenWindowsAutomatically={false}
          domStorageEnabled
          allowFileAccess={false}
          allowsLinkPreview={false}
          mixedContentMode="never"
          startInLoadingState
          renderLoading={() => (
            <View style={[StyleSheet.absoluteFill, styles.center]}>
              <ActivityIndicator color={t.accent} />
            </View>
          )}
          style={styles.web}
        />
      )}
    </View>
  );
}

function ToolButton({
  icon,
  label,
  hint,
  onPress,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  hint: string;
  onPress: () => void;
}) {
  const t = useTheme();
  const styles = useStyles();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      style={({ pressed }) => [styles.tool, pressed && styles.toolPressed]}
    >
      <Ionicons name={icon} size={16} color={t.textSecondary} />
      <Text style={styles.toolText} numberOfLines={1}>
        {padForClip(label)}
      </Text>
    </Pressable>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: t.surfacePrimary },
  web: { flex: 1, backgroundColor: t.surfacePrimary },
  toolbar: {
    flexDirection: 'row',
    gap: t.spaceSm,
    paddingHorizontal: t.spaceMd,
    paddingVertical: t.spaceSm,
    backgroundColor: t.surfaceSecondary,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: t.borderDefault,
  },
  tool: {
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: t.spaceXs,
    paddingHorizontal: t.spaceMd,
    paddingVertical: t.spaceXs + 2,
    borderRadius: t.radFull,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.borderDefault,
  },
  toolPressed: { backgroundColor: t.surfaceTertiary },
  toolText: { color: t.textSecondary, fontSize: t.fontSizeSm },
  ask: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: t.spaceSm,
    paddingHorizontal: t.spaceMd,
    paddingVertical: t.spaceSm,
    backgroundColor: t.surfaceTertiary,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: t.borderDefault,
  },
  askText: { flex: 1, color: t.textSecondary, fontSize: t.fontSizeSm },
  askButton: { paddingHorizontal: t.spaceSm, paddingVertical: t.spaceXs },
  askLink: { color: t.accent, fontSize: t.fontSizeSm },
}));
