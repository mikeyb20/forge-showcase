import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type TextStyle } from 'react-native';
import { libraryApi, LibraryError, type LibrarySearchResult } from '@forge/sdk';
import { Button } from '../ui/Button.tsx';
import { makeStyles } from '../../theme/makeStyles.ts';
import { useTheme } from '../../theme/useTheme.ts';
import { padForClip } from '../../state/textPad.ts';

interface Props {
  pattern: string;
  /** One-book search; otherwise `books` (same-language books), else all books in `lang` (D-78). */
  book?: string;
  books?: readonly string[];
  lang: string;
  /** How many books the search covers, for the count line. */
  booksSearched: number;
  onOpen: (r: LibrarySearchResult) => void;
}

type State =
  | { status: 'loading' }
  | { status: 'error'; reason: string }
  | { status: 'ready'; total: number; results: LibrarySearchResult[]; more: boolean; titlesOnly: boolean };

const reasonOf = (e: unknown) => (e instanceof LibraryError ? e.message : 'The library did not answer.');

/** AC-257 on the phone: title, book name and snippet, 25 at a time with "More results". */
export function LibrarySearchResults({ pattern, book, books, lang, booksSearched, onOpen }: Props) {
  const t = useTheme();
  const styles = useStyles();
  const [state, setState] = useState<State>({ status: 'loading' });
  const [loadingMore, setLoadingMore] = useState(false);
  const booksKey = books?.join(',') ?? '';
  const list = useCallback(() => (booksKey ? booksKey.split(',') : undefined), [booksKey]);

  useEffect(() => {
    let live = true;
    setState({ status: 'loading' });
    libraryApi
      .search({ pattern, book, books: list(), lang })
      .then((p) => {
        if (!live) return;
        setState({
          status: 'ready',
          total: p.total,
          results: p.results,
          more: !p.titlesOnly && p.results.length > 0 && p.results.length < p.total,
          titlesOnly: !!p.titlesOnly,
        });
      })
      .catch((e: unknown) => {
        if (live) setState({ status: 'error', reason: reasonOf(e) });
      });
    return () => {
      live = false;
    };
  }, [pattern, book, list, lang]);

  const loadMore = useCallback(async () => {
    if (state.status !== 'ready') return;
    setLoadingMore(true);
    try {
      const p = await libraryApi.search({ pattern, book, books: list(), lang, offset: state.results.length });
      const results = [...state.results, ...p.results];
      setState({ ...state, total: p.total, results, more: p.results.length > 0 && results.length < p.total });
    } catch (e) {
      setState({ status: 'error', reason: reasonOf(e) });
    } finally {
      setLoadingMore(false);
    }
  }, [state, pattern, book, list, lang]);

  if (state.status === 'loading') {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={t.accent} />
      </View>
    );
  }
  if (state.status === 'error') {
    return (
      <View style={styles.error} accessibilityRole="alert">
        <Text style={styles.errorText}>{padForClip(`The library could not run this search: ${state.reason}`)}</Text>
      </View>
    );
  }
  const scope = book ? 'this book' : `${booksSearched} ${booksSearched === 1 ? 'book' : 'books'}`;
  return (
    <View>
      <Text style={styles.count}>
        {padForClip(
          state.total === 0
            ? `No results in ${scope}.`
            : `About ${state.total.toLocaleString()} ${state.total === 1 ? 'result' : 'results'} in ${scope}`,
        )}
      </Text>
      {state.titlesOnly && (
        <Text style={styles.count}>
          {padForClip('This book holds several languages, so the library can only match article titles here.')}
        </Text>
      )}
      {state.results.map((r) => (
        <Pressable
          key={`${r.book}/${r.path}`}
          onPress={() => onOpen(r)}
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          accessibilityRole="link"
        >
          <Text style={styles.title}>{padForClip(r.title)}</Text>
          {!!r.bookTitle && <Text style={styles.book}>{padForClip(r.bookTitle)}</Text>}
          {r.snippet.length > 0 && (
            <Text style={styles.snippet} numberOfLines={4}>
              {r.snippet.map((p, i) => (
                <Text key={i} style={p.hit ? styles.hit : undefined}>
                  {p.text}
                </Text>
              ))}
            </Text>
          )}
        </Pressable>
      ))}
      {state.more && (
        <View style={styles.more}>
          <Button variant="secondary" label="More results" onPress={() => void loadMore()} loading={loadingMore} />
        </View>
      )}
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  center: { paddingVertical: t.space2xl, alignItems: 'center' },
  error: {
    marginTop: t.spaceMd,
    padding: t.spaceMd,
    borderRadius: t.radMd,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.error,
  },
  errorText: { color: t.textPrimary, fontSize: t.fontSizeSm },
  count: { color: t.textMuted, fontSize: t.fontSizeSm, marginTop: t.spaceMd, marginBottom: t.spaceXs },
  row: {
    paddingVertical: t.spaceMd,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: t.borderSubtle,
  },
  pressed: { backgroundColor: t.surfaceSecondary },
  title: { color: t.accent, fontSize: t.fontSizeMd, fontWeight: t.fontWeightSemibold as TextStyle['fontWeight'] },
  book: { color: t.textMuted, fontSize: t.fontSizeXs, marginTop: 2 },
  snippet: { color: t.textSecondary, fontSize: t.fontSizeSm, marginTop: t.spaceXs },
  hit: { color: t.textPrimary, fontWeight: t.fontWeightSemibold as TextStyle['fontWeight'] },
  more: { marginTop: t.spaceMd, alignItems: 'flex-start' },
}));
