import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  type TextStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  searchApi,
  type SearchFile,
  type SearchMessage,
  type SearchNote,
  type SearchProject,
  type SearchResults,
  type SearchUser,
} from '@forge/sdk';
import { useTheme } from '../theme/useTheme.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { ListRow } from '../components/ui/ListRow.tsx';
import { EmptyState } from '../components/ui/EmptyState.tsx';
import { Avatar } from '../components/ui/Avatar.tsx';
import { useDebouncedValue } from '../hooks/useDebouncedValue.ts';
import { NoteSearchPanel } from '../components/search/NoteSearchPanel.tsx';
import { navigateToTarget } from '../navigation/navigationRef.ts';
import {
  fileResultTarget,
  hasValidSearchQuery,
  isSearchResultsEmpty,
  messageResultTarget,
  noteHitFacts,
  noteResultTarget,
  projectResultTarget,
  SEARCH_TABS,
  type SearchType,
} from '../state/searchResults.ts';
import type { SearchScreenProps } from '../navigation/types.ts';
import { stripMarkdownSyntax } from '../state/markdownPreview.ts';
import { padForClip } from '../state/textPad.ts';

interface ResultsState {
  query: string;
  type: SearchType;
  data: SearchResults | null;
}

function formatFileMeta(mime: string, sizeBytes: number): string {
  const kb = Math.max(1, Math.round(sizeBytes / 1024));
  return `${mime} · ${kb} KB`;
}

export function SearchScreen({ navigation }: SearchScreenProps) {
  const t = useTheme();
  const styles = useStyles();
  const [query, setQuery] = useState('');
  const debounced = useDebouncedValue(query, 300);
  const [activeType, setActiveType] = useState<SearchType>('all');
  const [resultsState, setResultsState] = useState<ResultsState | null>(null);

  const valid = hasValidSearchQuery(debounced);

  const notesTab = activeType === 'notes';

  useEffect(() => {
    if (!valid) {
      setResultsState(null);
      return;
    }
    // The Notes tab runs its own filtered, paged search (NoteSearchPanel).
    if (notesTab) return;
    let cancelled = false;
    searchApi
      .search(debounced.trim(), activeType)
      .then((data) => {
        if (!cancelled) setResultsState({ query: debounced, type: activeType, data });
      })
      .catch(() => {
        if (!cancelled) setResultsState({ query: debounced, type: activeType, data: null });
      });
    return () => {
      cancelled = true;
    };
  }, [debounced, activeType, valid, notesTab]);

  const matchesCurrent =
    resultsState?.query === debounced && resultsState?.type === activeType;
  const loading = valid && !matchesCurrent;
  const results = matchesCurrent ? resultsState!.data : null;

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <SearchTopBar query={query} onChangeText={setQuery} onCancel={() => navigation.goBack()} />
      <SearchTabs active={activeType} onSelect={setActiveType} />
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {!valid ? (
          <Text style={styles.hint}>Type at least 2 characters to search.</Text>
        ) : notesTab ? (
          <NoteSearchPanel query={debounced.trim()} onPressNote={(id) => navigateToTarget(noteResultTarget(id))} />
        ) : loading ? (
          <ActivityIndicator style={styles.loading} color={t.accent} />
        ) : results && !isSearchResultsEmpty(results) ? (
          <ResultSections
            results={results}
            onPressFile={(id) => navigateToTarget(fileResultTarget(id))}
            onPressNote={(id) => navigateToTarget(noteResultTarget(id))}
            onPressMessage={(id) => navigateToTarget(messageResultTarget(id))}
            onPressProject={(id) => navigateToTarget(projectResultTarget(id))}
          />
        ) : (
          <EmptyState title="No results" description="Try a different search term." />
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function SearchTopBar({
  query,
  onChangeText,
  onCancel,
}: {
  query: string;
  onChangeText: (v: string) => void;
  onCancel: () => void;
}) {
  const t = useTheme();
  const styles = useStyles();
  return (
    <View style={styles.topBar}>
      <TextInput
        value={query}
        onChangeText={onChangeText}
        placeholder="Search Forge…"
        placeholderTextColor={t.textMuted}
        autoCapitalize="none"
        autoCorrect={false}
        autoFocus
        returnKeyType="search"
        style={styles.input}
      />
      <Pressable onPress={onCancel} hitSlop={8}>
        <Text style={styles.cancel}>{padForClip('Cancel')}</Text>
      </Pressable>
    </View>
  );
}

function SearchTabs({
  active,
  onSelect,
}: {
  active: SearchType;
  onSelect: (type: SearchType) => void;
}) {
  const styles = useStyles();
  return (
    <View style={styles.tabRow}>
      {SEARCH_TABS.map((tab) => {
        const isActive = tab.id === active;
        return (
          <Pressable
            key={tab.id}
            onPress={() => onSelect(tab.id)}
            style={[styles.tab, isActive && styles.tabActive]}
          >
            <Text style={[styles.tabText, isActive && styles.tabTextActive]}>{tab.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function ResultSections({
  results,
  onPressFile,
  onPressNote,
  onPressMessage,
  onPressProject,
}: {
  results: SearchResults;
  onPressFile: (fileId: number) => void;
  onPressNote: (noteId: number) => void;
  onPressMessage: (channelId: number) => void;
  onPressProject: (projectId: number) => void;
}) {
  const styles = useStyles();
  return (
    <>
      <ProjectsSection items={results.projects} onPress={onPressProject} />
      <FilesSection items={results.files} onPress={onPressFile} />
      <NotesSection items={results.notes} onPress={onPressNote} />
      <UsersSection items={results.users} />
      <MessagesSection items={results.messages} onPress={onPressMessage} />
      <View style={styles.bottomSpacer} />
    </>
  );
}

function ProjectsSection({
  items,
  onPress,
}: {
  items?: SearchProject[];
  onPress: (projectId: number) => void;
}) {
  return (
    <Section title="Projects" items={items}
      renderRow={(p) => (
        <ListRow
          key={`p-${p.id}`}
          title={p.title}
          subtitle={`@${p.owner_username}`}
          onPress={() => onPress(p.id)}
        />
      )}
    />
  );
}

function FilesSection({ items, onPress }: { items?: SearchFile[]; onPress: (id: number) => void }) {
  return (
    <Section title="Files" items={items}
      renderRow={(f) => (
        <ListRow
          key={`f-${f.id}`}
          title={f.filename}
          subtitle={formatFileMeta(f.mime_type, f.size_bytes)}
          onPress={() => onPress(f.id)}
        />
      )}
    />
  );
}

function NotesSection({ items, onPress }: { items?: SearchNote[]; onPress: (id: number) => void }) {
  return (
    <Section title="Notes" items={items}
      renderRow={(n) => (
        <ListRow
          key={`n-${n.id}`}
          title={n.title}
          subtitle={[noteHitFacts(n), stripMarkdownSyntax(n.snippet)].filter(Boolean).join(' · ')}
          onPress={() => onPress(n.id)}
        />
      )}
    />
  );
}

function UsersSection({ items }: { items?: SearchUser[] }) {
  return (
    <Section title="Users" caption="Open on web" items={items}
      renderRow={(u) => (
        <ListRow
          key={`u-${u.id}`}
          leading={<Avatar uri={u.avatar_path} name={u.display_name ?? u.username} size={36} />}
          title={u.display_name ?? u.username}
          subtitle={`@${u.username}`}
        />
      )}
    />
  );
}

function MessagesSection({
  items,
  onPress,
}: {
  items?: SearchMessage[];
  onPress: (channelId: number) => void;
}) {
  return (
    <Section title="Messages" items={items}
      renderRow={(m) => (
        <ListRow
          key={`m-${m.id}`}
          title={m.content}
          subtitle={`@${m.sender_username}`}
          onPress={() => onPress(m.channel_id)}
        />
      )}
    />
  );
}

function Section<T extends { id: number }>({
  title,
  caption,
  items,
  renderRow,
}: {
  title: string;
  caption?: string;
  items: T[] | undefined;
  renderRow: (item: T) => React.ReactNode;
}) {
  const styles = useStyles();
  if (!items?.length) return null;
  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>{title}</Text>
        {caption && <Text style={styles.sectionCaption}>{caption}</Text>}
      </View>
      {items.map(renderRow)}
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceMd,
    gap: t.spaceMd,
  },
  input: {
    flex: 1,
    backgroundColor: t.surfaceTertiary,
    color: t.textPrimary,
    fontSize: t.fontSizeMd,
    borderRadius: t.radLg,
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceMd,
  },
  cancel: { color: t.accent, fontSize: t.fontSizeMd },
  tabRow: {
    flexDirection: 'row',
    paddingHorizontal: t.spaceMd,
    paddingBottom: t.spaceSm,
    gap: t.spaceSm,
    flexWrap: 'wrap',
  },
  tab: { paddingHorizontal: t.spaceMd, paddingVertical: t.spaceSm, borderRadius: 999 },
  tabActive: { backgroundColor: t.accentMuted },
  tabText: { color: t.textMuted, fontSize: t.fontSizeSm },
  tabTextActive: { color: t.accent, fontWeight: t.fontWeightSemibold as TextStyle['fontWeight'] },
  body: { paddingBottom: 24 },
  hint: { color: t.textMuted, fontSize: t.fontSizeSm, padding: t.spaceXl, textAlign: 'center' },
  loading: { marginTop: 32 },
  section: { marginTop: 8 },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceSm,
  },
  sectionTitle: {
    color: t.textSecondary,
    fontSize: t.fontSizeXs,
    fontWeight: t.fontWeightSemibold as TextStyle['fontWeight'],
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  sectionCaption: { color: t.textMuted, fontSize: t.fontSizeXs },
  bottomSpacer: { height: 24 },
}));
