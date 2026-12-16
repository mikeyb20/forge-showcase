import { useEffect } from 'react';
import { ActivityIndicator, ScrollView, Text, View, type TextStyle } from 'react-native';
import { libraryBookDetail } from '@forge/sdk';
import { useLibraryCatalog } from '../components/library/LibraryCatalog.tsx';
import { LibraryNotSetUp } from '../components/library/LibraryNotSetUp.tsx';
import { LibrarySearchBox } from '../components/library/LibrarySearchBox.tsx';
import { LibrarySearchResults } from '../components/library/LibrarySearchResults.tsx';
import { BookIcon } from '../components/library/BookIcon.tsx';
import { Button } from '../components/ui/Button.tsx';
import { EmptyState } from '../components/ui/EmptyState.tsx';
import { bookSearchLanguage } from '../state/libraryHome.ts';
import { padForClip } from '../state/textPad.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import type { LibraryBookScreenProps } from '../navigation/types.ts';

/** One book: open its main page, or search inside it with title suggestions (AC-257). */
export function LibraryBookScreen({ navigation, route }: LibraryBookScreenProps) {
  const t = useTheme();
  const styles = useStyles();
  const { state, reload } = useLibraryCatalog();
  const pattern = route.params.q?.trim() ?? '';
  const book = state.status === 'ready' ? state.books.find((b) => b.name === route.params.book) : undefined;

  useEffect(() => {
    navigation.setOptions({ title: book?.title || route.params.book });
  }, [navigation, book?.title, route.params.book]);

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
  if (!book) {
    return (
      <View style={[styles.container, styles.center]}>
        <EmptyState
          title="This book is not in the library"
          action={<Button variant="secondary" label="All books" onPress={() => navigation.navigate('LibraryHome')} />}
        />
      </View>
    );
  }

  const detail = libraryBookDetail(book);
  const openArticle = (path: string) => navigation.push('LibraryArticle', { book: book.name, path });
  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <View style={styles.head}>
        <BookIcon book={book} size={56} />
        <View style={styles.headText}>
          <Text style={styles.title}>{padForClip(book.title || book.name)}</Text>
          {!!book.summary && <Text style={styles.summary}>{padForClip(book.summary)}</Text>}
          {!!detail && <Text style={styles.muted}>{padForClip(detail)}</Text>}
        </View>
      </View>
      <View style={styles.open}>
        <Button label="Open book" onPress={() => openArticle('')} fullWidth />
      </View>
      <LibrarySearchBox
        initial={pattern}
        placeholder="Search this book"
        suggestBook={book.name}
        onSearch={(q) => navigation.setParams({ q })}
        onOpenSuggestion={openArticle}
      />
      <Text
        style={styles.link}
        accessibilityRole="button"
        onPress={() =>
          navigation.navigate('LibraryHome', { ...(pattern ? { q: pattern } : {}), lang: bookSearchLanguage(book, 'eng') })
        }
      >
        {padForClip('Search all books instead')}
      </Text>
      {!!pattern && (
        <LibrarySearchResults
          key={pattern}
          pattern={pattern}
          book={book.name}
          lang={bookSearchLanguage(book, 'eng')}
          booksSearched={1}
          onOpen={(r) => openArticle(r.path)}
        />
      )}
    </ScrollView>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  center: { alignItems: 'center', justifyContent: 'center' },
  content: { padding: t.spaceLg, paddingBottom: t.space2xl },
  head: { flexDirection: 'row', gap: t.spaceMd, alignItems: 'flex-start' },
  headText: { flex: 1 },
  title: { color: t.textPrimary, fontSize: t.fontSizeLg, fontWeight: t.fontWeightSemibold as TextStyle['fontWeight'] },
  summary: { color: t.textSecondary, fontSize: t.fontSizeSm, marginTop: t.spaceXs },
  muted: { color: t.textMuted, fontSize: t.fontSizeXs, marginTop: t.spaceXs },
  open: { marginVertical: t.spaceLg },
  link: { color: t.accent, fontSize: t.fontSizeSm, marginTop: t.spaceMd },
}));
