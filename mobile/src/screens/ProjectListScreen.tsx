import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Text, View } from 'react-native';
import { coverKey, getApiClient, projectsApi, type Project } from '@forge/sdk';
import {
  mergeProjectPages,
  nextProjectCursor,
  PROJECT_PAGE_SIZE,
  projectCoverUrl,
  projectSubtitle,
} from '../state/projectList.ts';
import { Button } from '../components/ui/Button.tsx';
import { EmptyState } from '../components/ui/EmptyState.tsx';
import { ListRow } from '../components/ui/ListRow.tsx';
import { Skeleton } from '../components/ui/Skeleton.tsx';
import { CoverTile } from '../components/ui/CoverTile.tsx';
import { useCoverShades } from '@forge/sdk-react';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import type { ProjectListScreenProps } from '../navigation/types.ts';

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : 'Unknown error';
}

// Same shape as AllTracksScreen's useTrackLibrary: first-page error replaces the list,
// next-page error goes in the footer with its own retry, and a reload supersedes any
// page still in flight.
function useProjectList() {
  const [items, setItems] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const inFlight = useRef(false);
  const generation = useRef(0);

  const reload = useCallback(() => {
    const gen = ++generation.current;
    inFlight.current = true;
    setLoading(true);
    setLoadingMore(false);
    setError(null);
    setMoreError(null);
    projectsApi
      .list({ limit: PROJECT_PAGE_SIZE })
      .then((res) => {
        if (gen !== generation.current) return;
        setItems(mergeProjectPages([], res.projects));
        setCursor(nextProjectCursor(res));
      })
      .catch((e: unknown) => {
        if (gen === generation.current) setError(errMsg(e));
      })
      .finally(() => {
        if (gen !== generation.current) return;
        inFlight.current = false;
        setLoading(false);
      });
  }, []);

  const loadMore = useCallback(() => {
    if (!cursor || inFlight.current) return;
    const gen = generation.current;
    inFlight.current = true;
    setLoadingMore(true);
    setMoreError(null);
    projectsApi
      .list({ limit: PROJECT_PAGE_SIZE, cursor })
      .then((res) => {
        if (gen !== generation.current) return;
        setItems((prev) => mergeProjectPages(prev, res.projects));
        setCursor(nextProjectCursor(res));
      })
      .catch((e: unknown) => {
        if (gen === generation.current) setMoreError(errMsg(e));
      })
      .finally(() => {
        if (gen !== generation.current) return;
        inFlight.current = false;
        setLoadingMore(false);
      });
  }, [cursor]);

  useEffect(() => {
    reload();
  }, [reload]);

  return { items, loading, loadingMore, error, moreError, hasMore: cursor !== null, reload, loadMore };
}

export function ProjectListScreen({ navigation }: ProjectListScreenProps) {
  const styles = useStyles();
  const t = useTheme();
  const list = useProjectList();
  const { shades } = useCoverShades('project', list.items.map((p) => coverKey(p)));
  const client = getApiClient();

  if (list.loading && list.items.length === 0 && !list.error) {
    return (
      <View style={styles.container}>
        <View style={styles.skeletonWrap}>
          <Skeleton lines={6} height={48} />
        </View>
      </View>
    );
  }

  if (list.error && list.items.length === 0) {
    return (
      <View style={[styles.container, styles.center]}>
        <EmptyState
          title="Couldn't load projects"
          description={list.error}
          action={<Button label="Retry" onPress={list.reload} />}
        />
      </View>
    );
  }

  return (
    <FlatList
      style={styles.container}
      data={list.items}
      keyExtractor={(p) => String(p.id)}
      renderItem={({ item }) => (
        <ListRow
          // Fix list 70: the real cover when there is one, else the saved placeholder.
          leading={
            <CoverTile
              type="project"
              name={item.title || 'Untitled'}
              shade={shades[coverKey(item)]}
              imageUrl={projectCoverUrl(item, client.getBaseUrl(), client.getUrlToken())}
              size={44}
            />
          }
          title={item.title || 'Untitled'}
          subtitle={projectSubtitle(item) || undefined}
          onPress={() =>
            navigation.navigate('ProjectDetail', { projectId: item.id, projectTitle: item.title })
          }
        />
      )}
      refreshing={list.loading}
      onRefresh={list.reload}
      onEndReached={list.hasMore && !list.moreError ? list.loadMore : undefined}
      onEndReachedThreshold={0.4}
      ListFooterComponent={
        list.loadingMore ? (
          <View style={styles.footer}>
            <ActivityIndicator color={t.accent} />
          </View>
        ) : list.moreError ? (
          <View style={styles.footer}>
            <Text style={styles.footerError}>Couldn't load more projects</Text>
            <Button variant="tonal" label="Retry" onPress={list.loadMore} />
          </View>
        ) : null
      }
      ListEmptyComponent={
        <EmptyState title="No projects yet" description="Projects you can see show up here." />
      }
      contentContainerStyle={list.items.length === 0 ? styles.emptyContent : undefined}
    />
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  center: { justifyContent: 'center' },
  skeletonWrap: { padding: t.spaceLg },
  emptyContent: { flexGrow: 1, justifyContent: 'center' },
  footer: { alignItems: 'center', paddingVertical: t.spaceLg, gap: t.spaceSm },
  footerError: { color: t.textMuted, fontSize: t.fontSizeSm },
}));
