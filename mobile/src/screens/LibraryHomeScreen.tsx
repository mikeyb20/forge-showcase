import { useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, Text, View } from 'react-native';
import { formatBytes, libraryBookDetail } from '@forge/sdk';
import { useLibraryCatalog } from '../components/library/LibraryCatalog.tsx';
import { LibraryNotSetUp } from '../components/library/LibraryNotSetUp.tsx';
import { LibrarySearchBox } from '../components/library/LibrarySearchBox.tsx';
import { LibrarySearchResults } from '../components/library/LibrarySearchResults.tsx';
import { BookIcon } from '../components/library/BookIcon.tsx';
import { Chip } from '../components/ui/Chip.tsx';
import { ListRow } from '../components/ui/ListRow.tsx';
import { categoryLabel, libraryHomeSearch, libraryShelf } from '../state/libraryHome.ts';
import { padForClip } from '../state/textPad.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import type { LibraryHomeScreenProps } from '../navigation/types.ts';

/** More > Tools > Library (AC-265): the books, and a search over every book in one language. */
export function LibraryHomeScreen({ navigation, route }: LibraryHomeScreenProps) {
  const t = useTheme();
  const styles = useStyles();
  const { state, reload } = useLibraryCatalog();
  const pattern = route.params?.q?.trim() ?? '';
  const [category, setCategory] = useState<string | null>(null);

  const books = state.status === 'ready' ? state.books : [];
  const languages = state.status === 'ready' ? state.languages : [];
  const search = useMemo(() => libraryHomeSearch(books, languages, route.params?.lang), [books, languages, route.params?.lang]);
  const shelf = useMemo(() => libraryShelf(books, category), [books, category]);

  if (state.status === 'loading') {
    return (
      <View style={[styles.container, styles.center]}>
        <ActivityIndicator color={t.accent} />
      </View>
    );
  }
  if (state.status === 'not-set-up') {
    return (
      <View style={[styles.container, styles.center]}>
        <LibraryNotSetUp oldPath={state.oldPath} onRetry={reload} />
      </View>
    );
  }

  const total = books.length > 0 && books.every((b) => b.sizeBytes != null) ? books.reduce((s, b) => s + (b.sizeBytes ?? 0), 0) : null;
  const setQuery = (q: string) => navigation.setParams({ q: q || undefined });

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <LibrarySearchBox initial={pattern} placeholder={search.placeholder} onSearch={setQuery} />
      {search.showPicker && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chips} contentContainerStyle={styles.chipRow}>
          {search.languages.map((l) => (
            <Chip
              key={l.code}
              label={`${l.label} (${l.count})`}
              active={l.code === search.lang}
              onPress={() => navigation.setParams({ lang: l.code })}
            />
          ))}
        </ScrollView>
      )}

      {pattern ? (
        <>
          <Text style={styles.link} onPress={() => setQuery('')} accessibilityRole="button">
            {padForClip('Back to all books')}
          </Text>
          <LibrarySearchResults
            key={`${pattern}|${search.lang}`}
            pattern={pattern}
            book={search.scope.book ?? undefined}
            books={search.scope.book ? undefined : search.scope.books}
            lang={search.lang}
            booksSearched={search.scope.books.length}
            onOpen={(r) => navigation.push('LibraryArticle', { book: r.book, path: r.path })}
          />
          {search.scope.leftOut.length > 0 && (
            <View style={styles.leftOut}>
              <Text style={styles.muted}>
                {padForClip('Not in this search (they hold several languages, so search them from their own page):')}
              </Text>
              {search.scope.leftOut.map((b) => (
                <Text
                  key={b.name}
                  style={styles.link}
                  onPress={() => navigation.navigate('LibraryBook', { book: b.name, q: pattern })}
                  accessibilityRole="link"
                >
                  {padForClip(b.title)}
                </Text>
              ))}
            </View>
          )}
        </>
      ) : (
        <>
          {shelf.categories.length > 0 && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chips} contentContainerStyle={styles.chipRow}>
              <Chip label="All" active={category === null} onPress={() => setCategory(null)} />
              {shelf.categories.map((c) => (
                <Chip key={c} label={categoryLabel(c)} active={category === c} onPress={() => setCategory(c)} />
              ))}
            </ScrollView>
          )}
          <Text style={styles.muted}>
            {padForClip(
              `${books.length} ${books.length === 1 ? 'book' : 'books'}` +
                (total != null ? ` · ${formatBytes(total)}` : '') +
                (category ? ` · ${shelf.shown.length} in ${categoryLabel(category)}` : '') +
                ' · works with the internet down',
            )}
          </Text>
          {books.length === 0 ? (
            <Text style={styles.muted}>{padForClip('The library has no books yet.')}</Text>
          ) : (
            <View style={styles.list}>
              {shelf.shown.map((b) => (
                <ListRow
                  key={b.name}
                  leading={<BookIcon book={b} />}
                  title={b.title || b.name}
                  subtitle={[libraryBookDetail(b), b.summary].filter(Boolean).join(' · ') || undefined}
                  onPress={() => navigation.navigate('LibraryBook', { book: b.name })}
                />
              ))}
            </View>
          )}
        </>
      )}
    </ScrollView>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  center: { alignItems: 'center', justifyContent: 'center' },
  content: { padding: t.spaceLg, paddingBottom: t.space2xl },
  chips: { marginTop: t.spaceMd, flexGrow: 0 },
  chipRow: { gap: t.spaceSm },
  muted: { color: t.textMuted, fontSize: t.fontSizeSm, marginTop: t.spaceMd },
  link: { color: t.accent, fontSize: t.fontSizeSm, marginTop: t.spaceMd },
  leftOut: { marginTop: t.spaceSm },
  list: { marginTop: t.spaceSm, marginHorizontal: -t.spaceLg },
}));
