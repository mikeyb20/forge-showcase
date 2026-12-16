import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { mediaApi, type LibraryTrackInfo, type Track } from '@forge/sdk';
import { usePlayer } from '@forge/sdk-react';
import { formatTrackTime, trackTitle } from '@forge/sdk';
import { formatTrackSubtitle } from '../state/playerLabels.ts';
import {
  mergeTrackPages,
  nextTrackCursor,
  TRACK_PAGE_SIZE,
  type TrackCursor,
} from '../state/trackLibrary.ts';
import { padForClip } from '../state/textPad.ts';
import type { AllTracksScreenProps } from '../navigation/types.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import { EmptyState } from '../components/ui/EmptyState.tsx';
import { Button } from '../components/ui/Button.tsx';
import { Skeleton } from '../components/ui/Skeleton.tsx';
import { CoverTile } from '../components/ui/CoverTile.tsx';
import { useCoverShades } from '@forge/sdk-react';
import { trackAlbumCover } from '../state/coverShades.ts';

interface TrackLibraryState {
  items: LibraryTrackInfo[];
  /** First page in flight (or a retry after a first-page failure). */
  loading: boolean;
  loadingMore: boolean;
  /** First-page error: replaces the list. */
  error: string | null;
  /** Next-page error: shown in the footer with its own retry. */
  moreError: string | null;
  hasMore: boolean;
  reload: () => void;
  loadMore: () => void;
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : 'Unknown error';
}

function useTrackLibrary(): TrackLibraryState {
  const [items, setItems] = useState<LibraryTrackInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [cursor, setCursor] = useState<TrackCursor | null>(null);
  // Guards against onEndReached firing several times for one page, and drops responses
  // from a load that a reload has superseded.
  const inFlight = useRef(false);
  const generation = useRef(0);

  const reload = useCallback(() => {
    const gen = ++generation.current;
    inFlight.current = true;
    setLoading(true);
    // A superseded loadMore bails before its finally clears this, so clear it here
    // or the footer spinner stays up after a pull-to-refresh.
    setLoadingMore(false);
    setError(null);
    setMoreError(null);
    mediaApi
      .listTracks(undefined, TRACK_PAGE_SIZE)
      .then((res) => {
        if (gen !== generation.current) return;
        setItems(mergeTrackPages([], res.tracks));
        setCursor(nextTrackCursor(res));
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
    mediaApi
      .listTracks(cursor, TRACK_PAGE_SIZE)
      .then((res) => {
        if (gen !== generation.current) return;
        setItems((prev) => mergeTrackPages(prev, res.tracks));
        setCursor(nextTrackCursor(res));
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

  return {
    items,
    loading,
    loadingMore,
    error,
    moreError,
    hasMore: cursor !== null,
    reload,
    loadMore,
  };
}

interface TrackRowProps {
  info: LibraryTrackInfo;
  /** Saved album shade for the placeholder (tracks without art). */
  albumShade: number | undefined;
  onPress: () => void;
}
function TrackRow({ info, albumShade, onPress }: TrackRowProps) {
  const styles = useStyles();
  const title = trackTitle({ title: info.title, filename: info.filename });
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`Play ${title}`}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
    >
      {info.cover_art_url ? (
        <Image
          source={{ uri: mediaApi.coverUrl(info.file_id) }}
          style={styles.cover}
          contentFit="cover"
          cachePolicy="memory-disk"
        />
      ) : (
        // Fix list 70: no album art -> the album's placeholder cover.
        <CoverTile
          type="album"
          name={trackAlbumCover(info).name}
          shade={albumShade}
          size={48}
          showType={false}
          style={styles.coverTile}
        />
      )}
      <View style={styles.rowText}>
        <Text style={styles.title} numberOfLines={1}>
          {title}
        </Text>
        <Text style={styles.subtitle} numberOfLines={1}>
          {formatTrackSubtitle({ artist: info.artist, album: info.album })}
        </Text>
      </View>
      <Text style={styles.duration}>{padForClip(formatTrackTime(info.duration_seconds))}</Text>
    </Pressable>
  );
}

interface FooterProps {
  loadingMore: boolean;
  moreError: string | null;
  onRetry: () => void;
}
function ListFooter({ loadingMore, moreError, onRetry }: FooterProps) {
  const t = useTheme();
  const styles = useStyles();
  if (loadingMore) {
    return (
      <View style={styles.footer}>
        <ActivityIndicator color={t.accent} />
      </View>
    );
  }
  if (moreError) {
    return (
      <View style={styles.footer}>
        <Text style={styles.footerError}>Couldn't load more tracks</Text>
        <Button variant="tonal" label="Retry" onPress={onRetry} />
      </View>
    );
  }
  return null;
}

export function AllTracksScreen(_props: AllTracksScreenProps) {
  const styles = useStyles();
  const lib = useTrackLibrary();
  const { playTrack } = usePlayer();
  const albumCovers = useCoverShades(
    'album',
    lib.items.filter((i) => !i.cover_art_url).map((i) => trackAlbumCover(i).key),
  );

  // Rebuilt only when the loaded list changes; stream/cover URLs carry the current token.
  const tracks: Track[] = useMemo(
    () => lib.items.map((info) => mediaApi.buildTrackFromPlaylist(info)),
    [lib.items],
  );

  const playAt = (idx: number) => {
    const target = tracks[idx];
    if (target) playTrack(target, tracks);
  };

  if (lib.loading && lib.items.length === 0) {
    return (
      <View style={styles.container}>
        <View style={styles.skeletonWrap}>
          <Skeleton lines={8} height={48} />
        </View>
      </View>
    );
  }

  if (lib.error && lib.items.length === 0) {
    return (
      <View style={[styles.container, styles.center]}>
        <EmptyState
          title="Couldn't load your tracks"
          description={lib.error}
          action={<Button label="Retry" onPress={lib.reload} />}
        />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <FlatList
        data={lib.items}
        keyExtractor={(item) => String(item.file_id)}
        renderItem={({ item, index }) => (
          <TrackRow
            info={item}
            albumShade={albumCovers.shades[trackAlbumCover(item).key]}
            onPress={() => playAt(index)}
          />
        )}
        ItemSeparatorComponent={() => <View style={styles.sep} />}
        onEndReached={lib.hasMore && !lib.moreError ? lib.loadMore : undefined}
        onEndReachedThreshold={0.5}
        refreshing={lib.loading}
        onRefresh={lib.reload}
        ListFooterComponent={
          <ListFooter
            loadingMore={lib.loadingMore}
            moreError={lib.moreError}
            onRetry={lib.loadMore}
          />
        }
        ListEmptyComponent={
          <EmptyState
            title="No tracks yet"
            description="Upload audio files in Files and they'll show up here."
          />
        }
        contentContainerStyle={lib.items.length === 0 ? styles.emptyContent : undefined}
      />
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  center: { justifyContent: 'center' },
  skeletonWrap: { padding: 16 },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: t.surfaceTertiary },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 64,
    paddingHorizontal: t.spaceLg,
    paddingVertical: 8,
  },
  rowPressed: { backgroundColor: t.surfaceSecondary },
  cover: { width: 48, height: 48, borderRadius: t.radSm, marginRight: 12 },
  coverTile: { marginRight: 12 },
  rowText: { flex: 1 },
  title: { color: t.textPrimary, fontSize: 15, fontWeight: '500' },
  subtitle: { color: t.textMuted, fontSize: 12, marginTop: 2 },
  duration: { color: t.textMuted, fontSize: 12, fontVariant: ['tabular-nums'], marginLeft: 8 },
  emptyContent: { flexGrow: 1, justifyContent: 'center' },
  footer: { alignItems: 'center', paddingVertical: t.spaceLg, gap: t.spaceSm },
  footerError: { color: t.textMuted, fontSize: t.fontSizeSm },
}));
