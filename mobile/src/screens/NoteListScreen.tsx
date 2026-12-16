import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert, FlatList, ScrollView, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { hasTag, notesApi, toggleTag, type Note } from '@forge/sdk';
import { useTagNames } from '@forge/sdk-react';
import { Chip } from '../components/ui/Chip.tsx';
import { NOTE_LIST_COPY, newNoteState, noteListMode, noteListQuery } from '../state/noteListMode.ts';
import { Button } from '../components/ui/Button.tsx';
import { EmptyState } from '../components/ui/EmptyState.tsx';
import { NoteCard } from '../components/notes/NoteCard.tsx';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import type { NoteListScreenProps } from '../navigation/types.ts';
import { HeaderIconButton } from '../components/ui/HeaderIconButton.tsx';
import { Skeleton } from '../components/ui/Skeleton.tsx';

export function NoteListScreen({ navigation, route }: NoteListScreenProps) {
  // Notes, the Reports list (AC-52: kind report, newest first by report date) or the
  // Inbox (AC-06: the caller's inbox items, newest first), all with cursor pagination.
  const params = route.name === 'NoteList' ? route.params : undefined;
  const mode = noteListMode(route.name, params?.kind);
  const reportsMode = mode === 'reports';
  const openLatest = params?.openLatest === true;
  const copy = NOTE_LIST_COPY[mode];
  const newState = newNoteState(mode);
  const newNote = useCallback(
    () => navigation.navigate('NoteEdit', newState ? { state: newState } : {}),
    [navigation, newState],
  );
  const styles = useStyles();
  const t = useTheme();
  const [notes, setNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [cursor, setCursor] = useState<string | null>(null);
  // AC-11: picked tag chips narrow the list to items with all of them.
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  // Read through a ref so the focus refetch (registered once) uses the current filter.
  const tagFilterRef = useRef(tagFilter);
  tagFilterRef.current = tagFilter;
  const tagNames = useTagNames();

  const fetch = useCallback(
    async (append: boolean) => {
      if (!append) setLoading(true);
      try {
        const data = await notesApi.list({
          ...(append && cursor ? { cursor } : {}),
          ...noteListQuery(mode, tagFilterRef.current),
        });
        setNotes((prev) => (append ? [...prev, ...data.notes] : data.notes));
        setHasMore(data.hasMore);
        setCursor(data.nextCursor);
      } catch (e) {
        Alert.alert('Failed to load notes', e instanceof Error ? e.message : 'Unknown error');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [cursor, mode],
  );

  useFocusEffect(
    useCallback(() => {
      void fetch(false);
      tagNames.reload();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );

  // A new tag filter starts the list again from the top.
  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    void fetch(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tagFilter]);

  const refresh = useCallback(() => {
    setRefreshing(true);
    void fetch(false);
  }, [fetch]);

  const loadMore = useCallback(() => {
    if (hasMore && !loading && cursor) void fetch(true);
  }, [hasMore, loading, cursor, fetch]);

  // From the "brief ready" notification: open the newest report once (AC-55).
  useEffect(() => {
    if (reportsMode && openLatest && !loading && notes.length > 0) {
      if (route.name === 'NoteList') navigation.setParams({ openLatest: false });
      navigation.navigate('NoteDetail', { noteId: notes[0].id });
    }
  }, [reportsMode, openLatest, loading, notes, navigation, route.name]);

  useLayoutEffect(() => {
    if (reportsMode) {
      navigation.setOptions({ title: 'Reports', headerRight: () => null });
      return;
    }
    navigation.setOptions({
      title: copy.title,
      headerRight: () => (
        <View style={styles.headerActions}>
          {mode === 'notes' && (
            <HeaderIconButton
              icon="newspaper-outline"
              accessibilityLabel="Reports"
              onPress={() => navigation.push('NoteList', { kind: 'report' })}
            />
          )}
          <HeaderIconButton icon="add" accessibilityLabel="New note" onPress={newNote} />
        </View>
      ),
    });
  }, [navigation, reportsMode, mode, copy.title, newNote, styles.headerActions]);

  const tagChips = [...tagFilter, ...tagNames.names.filter((n) => !hasTag(tagFilter, n))];
  const tagHeader =
    reportsMode || tagChips.length === 0 ? null : (
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.tagRow}
        accessibilityLabel="Filter by tag"
      >
        {tagChips.map((name) => (
          <Chip
            key={name}
            label={`#${name}`}
            active={hasTag(tagFilter, name)}
            onPress={() => setTagFilter((prev) => toggleTag(prev, name))}
          />
        ))}
      </ScrollView>
    );

  if (loading && notes.length === 0 && tagFilter.length === 0) {
    return (
      <View style={[styles.loadingWrap, styles.skeletonPad]}>
        <Skeleton lines={6} height={48} />
      </View>
    );
  }

  return (
    <FlatList
      style={styles.container}
      data={notes}
      keyExtractor={(n) => String(n.id)}
      renderItem={({ item }) => (
        <NoteCard note={item} onPress={() => navigation.navigate('NoteDetail', { noteId: item.id })} />
      )}
      ListHeaderComponent={tagHeader}
      refreshing={refreshing}
      onRefresh={refresh}
      onEndReached={loadMore}
      onEndReachedThreshold={0.4}
      ListEmptyComponent={
        loading ? null : tagFilter.length > 0 ? (
          <EmptyState title="Nothing here yet" description="No items have all the picked tags." />
        ) : reportsMode ? (
          <EmptyState title={copy.empty} description={copy.emptyHint} />
        ) : (
          <EmptyState
            title={copy.empty}
            description={copy.emptyHint}
            action={<Button label="New note" onPress={newNote} />}
          />
        )
      }
      contentContainerStyle={notes.length === 0 ? styles.emptyContent : styles.cards}
    />
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  loadingWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: t.surfacePrimary,
  },
  emptyContent: { flexGrow: 1, justifyContent: 'center' },
  // AC-149: cards with an 8 dp gap, like the web list.
  cards: { padding: t.spaceMd, gap: t.spaceSm },
  skeletonPad: { padding: t.spaceLg, justifyContent: 'flex-start' },
  headerActions: { flexDirection: 'row', alignItems: 'center' },
  tagRow: { gap: t.spaceSm, paddingBottom: t.spaceSm },
}));
