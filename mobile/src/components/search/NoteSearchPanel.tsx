import { useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { hasTag, noteKindLabel, searchApi, toggleTag, type NoteSearchPage } from '@forge/sdk';
import { useMyProjects, useTagNames } from '@forge/sdk-react';
import { Chip } from '../ui/Chip.tsx';
import { Button } from '../ui/Button.tsx';
import { ListRow } from '../ui/ListRow.tsx';
import { EmptyState } from '../ui/EmptyState.tsx';
import { useTheme } from '../../theme/useTheme.ts';
import { makeStyles } from '../../theme/makeStyles.ts';
import { stripMarkdownSyntax } from '../../state/markdownPreview.ts';
import {
  appendNotePage,
  NO_NOTE_FILTER,
  noteHitFacts,
  NOTE_SEARCH_KINDS,
  NOTE_SEARCH_STATES,
  noteSearchParams,
  type NoteSearchFilter,
} from '../../state/searchResults.ts';

interface Loaded {
  key: string;
  page: NoteSearchPage | null;
}

/**
 * The Notes tab of search (F-07): every kind (AC-27), narrowed by kind, state, project and
 * tag chips (AC-28), and paged by cursor with Load more (AC-29).
 */
export function NoteSearchPanel({ query, onPressNote }: { query: string; onPressNote: (id: number) => void }) {
  const t = useTheme();
  const styles = useStyles();
  const projects = useMyProjects();
  const tagNames = useTagNames();
  const [filter, setFilter] = useState<NoteSearchFilter>(NO_NOTE_FILTER);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [more, setMore] = useState(false);

  const key = JSON.stringify([query, noteSearchParams(filter)]);

  useEffect(() => {
    let live = true;
    const [q, params] = JSON.parse(key);
    searchApi
      .searchNotes(q, params)
      .then((page) => live && setLoaded({ key, page }))
      .catch(() => live && setLoaded({ key, page: null }));
    return () => {
      live = false;
    };
  }, [key]);

  const current = loaded?.key === key ? loaded : null;
  const page = current?.page ?? null;

  const loadMore = () => {
    if (!page?.nextCursor || more) return;
    setMore(true);
    searchApi
      .searchNotes(query, { ...noteSearchParams(filter), cursor: page.nextCursor })
      .then((next) => setLoaded({ key, page: appendNotePage(page, next) }))
      .catch(() => undefined)
      .finally(() => setMore(false));
  };

  const tagChips = [...filter.tags, ...tagNames.names.filter((n) => !hasTag(filter.tags, n))];

  return (
    <View>
      <ChipRow label="Filter by kind">
        <Chip label="All kinds" active={filter.kind === null} onPress={() => setFilter({ ...filter, kind: null })} />
        {NOTE_SEARCH_KINDS.map((k) => (
          <Chip key={k} label={noteKindLabel(k)} active={filter.kind === k} onPress={() => setFilter({ ...filter, kind: k })} />
        ))}
      </ChipRow>
      <ChipRow label="Filter by state">
        {NOTE_SEARCH_STATES.map((s) => (
          <Chip key={s.id} label={s.label} active={filter.state === s.id} onPress={() => setFilter({ ...filter, state: s.id })} />
        ))}
      </ChipRow>
      {projects.length > 0 && (
        <ChipRow label="Filter by project">
          <Chip label="All projects" active={filter.projectId === null} onPress={() => setFilter({ ...filter, projectId: null })} />
          {projects.map((p) => (
            <Chip key={p.id} label={p.title} active={filter.projectId === p.id} onPress={() => setFilter({ ...filter, projectId: p.id })} />
          ))}
        </ChipRow>
      )}
      {tagChips.length > 0 && (
        <ChipRow label="Filter by tag">
          {tagChips.map((name) => (
            <Chip
              key={name}
              label={`#${name}`}
              active={hasTag(filter.tags, name)}
              onPress={() => setFilter({ ...filter, tags: toggleTag(filter.tags, name) })}
            />
          ))}
        </ChipRow>
      )}
      {!current ? (
        <ActivityIndicator style={styles.loading} color={t.accent} />
      ) : page === null ? (
        <EmptyState title="Search failed" description="Try again." />
      ) : page.notes.length === 0 ? (
        <EmptyState title="No results" description="Try a different search term or fewer filters." />
      ) : (
        <View>
          {page.notes.map((n) => (
            <ListRow
              key={n.id}
              title={n.title}
              subtitle={[noteHitFacts(n), stripMarkdownSyntax(n.snippet)].filter(Boolean).join(' · ')}
              onPress={() => onPressNote(n.id)}
            />
          ))}
          {page.hasMore && (
            <View style={styles.more}>
              <Button label="Load more" variant="secondary" onPress={loadMore} loading={more} />
            </View>
          )}
        </View>
      )}
    </View>
  );
}

function ChipRow({ label, children }: { label: string; children: React.ReactNode }) {
  const styles = useStyles();
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row} accessibilityLabel={label}>
      {children}
    </ScrollView>
  );
}

const useStyles = makeStyles((t) => ({
  row: { flexDirection: 'row', gap: t.spaceSm, paddingHorizontal: t.spaceLg, paddingBottom: t.spaceSm },
  loading: { marginTop: 32 },
  more: { padding: t.spaceLg },
}));

