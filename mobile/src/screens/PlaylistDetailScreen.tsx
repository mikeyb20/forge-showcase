import { useCallback, useEffect, useLayoutEffect, useState, type ReactElement } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import DraggableFlatList, {
  type RenderItemParams,
} from 'react-native-draggable-flatlist';
import { Image } from 'expo-image';
import {
  coverKey,
  mediaApi,
  playlistsApi,
  shuffle as shuffleIndices,
  type PlaylistTrackInfo,
  type PlaylistWithTracks,
  type Track,
} from '@forge/sdk';
import { useAuth, usePlayer } from '@forge/sdk-react';
import { formatTrackTime, trackTitle } from '@forge/sdk';
import { formatTrackSubtitle } from '../state/playerLabels.ts';
import { AddTracksModal } from '../components/AddTracksModal.tsx';
import type { PlaylistDetailScreenProps } from '../navigation/types.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import { OVERLAY_SCRIM } from '../theme/constants.ts';
import { Ionicons } from '@expo/vector-icons';
import { padForClip } from '../state/textPad.ts';
import { trackAlbumCover } from '../state/coverShades.ts';
import { useCoverShades } from '@forge/sdk-react';
import { CoverTile } from '../components/ui/CoverTile.tsx';
import { EmptyState } from '../components/ui/EmptyState.tsx';
import { Button } from '../components/ui/Button.tsx';

interface PlaylistDetailState {
  playlist: PlaylistWithTracks | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

function usePlaylistDetail(playlistId: number): PlaylistDetailState {
  const [playlist, setPlaylist] = useState<PlaylistWithTracks | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setPlaylist(await playlistsApi.get(playlistId));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Unknown error');
    } finally {
      setLoading(false);
    }
  }, [playlistId]);

  useFocusEffect(useCallback(() => { void refresh(); }, [refresh]));

  return { playlist, loading, error, refresh };
}

interface PlaylistActions {
  playAll: () => void;
  shuffleAll: () => void;
  playTrackAt: (idx: number) => void;
}

function usePlaylistActions(
  tracks: Track[],
  playTrack: (track: Track, queue: Track[]) => void,
): PlaylistActions {
  const playAll = () => {
    if (tracks.length > 0) playTrack(tracks[0]!, tracks);
  };
  const shuffleAll = () => {
    if (tracks.length === 0) return;
    const order = shuffleIndices(tracks.length, { keepIndex: 0 });
    const shuffled = order.map((i) => tracks[i]!);
    playTrack(shuffled[0]!, shuffled);
  };
  const playTrackAt = (idx: number) => {
    const target = tracks[idx];
    if (target) playTrack(target, tracks);
  };
  return { playAll, shuffleAll, playTrackAt };
}

interface TrackMenuDeps {
  playlist: PlaylistWithTracks | null;
  refresh: () => Promise<void>;
  insertNext: (t: Track) => void;
  appendToQueue: (t: Track) => void;
}

interface TrackMenuApi {
  menuTrack: PlaylistTrackInfo | null;
  openFor: (info: PlaylistTrackInfo) => void;
  close: () => void;
  onPlayNext: () => void;
  onAppend: () => void;
  onRemove: () => Promise<void>;
}

function useTrackMenu(deps: TrackMenuDeps): TrackMenuApi {
  const [menuTrack, setMenuTrack] = useState<PlaylistTrackInfo | null>(null);
  const close = () => setMenuTrack(null);
  const openFor = (info: PlaylistTrackInfo) => setMenuTrack(info);

  const onPlayNext = () => {
    if (!menuTrack) return;
    deps.insertNext(mediaApi.buildTrackFromPlaylist(menuTrack));
    close();
  };
  const onAppend = () => {
    if (!menuTrack) return;
    deps.appendToQueue(mediaApi.buildTrackFromPlaylist(menuTrack));
    close();
  };
  const onRemove = async () => {
    if (!menuTrack || !deps.playlist) return;
    const fileId = menuTrack.file_id;
    close();
    try {
      await playlistsApi.removeTrack(deps.playlist.id, fileId);
      await deps.refresh();
    } catch (e: unknown) {
      Alert.alert('Remove failed', e instanceof Error ? e.message : 'Unknown error');
    }
  };

  return { menuTrack, openFor, close, onPlayNext, onAppend, onRemove };
}

interface TrackRowProps {
  info: PlaylistTrackInfo;
  /** Saved album shade for the placeholder (tracks without art). */
  albumShade: number | undefined;
  onTap: () => void;
  onLongPress: () => void;
  onDrag?: () => void;
  dragActive?: boolean;
}
function TrackRow({ info, albumShade, onTap, onLongPress, onDrag, dragActive }: TrackRowProps) {
  const t = useTheme();
  const styles = useStyles();
  return (
    <Pressable
      onPress={onTap}
      onLongPress={onLongPress}
      style={[styles.row, dragActive && styles.rowActive]}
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
          {trackTitle({ title: info.title, filename: info.filename })}
        </Text>
        <Text style={styles.subtitle} numberOfLines={1}>
          {formatTrackSubtitle({ artist: info.artist, album: info.album })}
        </Text>
      </View>
      <Text style={styles.duration}>{padForClip(formatTrackTime(info.duration_seconds))}</Text>
      {onDrag && (
        <Pressable onLongPress={onDrag} delayLongPress={120} hitSlop={8} style={styles.dragHandle}>
          <Ionicons name="reorder-three" size={24} color={t.textMuted} />
        </Pressable>
      )}
    </Pressable>
  );
}

interface TrackActionMenuProps {
  track: PlaylistTrackInfo | null;
  isOwner: boolean;
  onPlayNext: () => void;
  onAppend: () => void;
  onRemove: () => void;
  onClose: () => void;
}
function TrackActionMenu(p: TrackActionMenuProps) {
  const styles = useStyles();
  const headerLabel = p.track
    ? trackTitle({ title: p.track.title, filename: p.track.filename })
    : '';
  return (
    <Modal
      visible={p.track !== null}
      transparent
      animationType="fade"
      onRequestClose={p.onClose}
    >
      <Pressable style={styles.menuBackdrop} onPress={p.onClose}>
        <Pressable style={styles.menuCard} onPress={(e) => e.stopPropagation()}>
          <Text style={styles.menuHeader} numberOfLines={1}>{headerLabel}</Text>
          <Pressable style={styles.menuItem} onPress={p.onPlayNext}>
            <Text style={styles.menuItemTxt}>Play next</Text>
          </Pressable>
          <Pressable style={styles.menuItem} onPress={p.onAppend}>
            <Text style={styles.menuItemTxt}>Add to queue</Text>
          </Pressable>
          {p.isOwner && (
            <Pressable style={styles.menuItem} onPress={p.onRemove}>
              <Text style={[styles.menuItemTxt, styles.menuDestructive]}>
                Remove from playlist
              </Text>
            </Pressable>
          )}
          <Pressable style={[styles.menuItem, styles.menuCancel]} onPress={p.onClose}>
            <Text style={styles.menuCancelTxt}>Cancel</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

interface DetailHeaderProps {
  showPlayback: boolean;
  onPlayAll: () => void;
  onShuffleAll: () => void;
  onAdd?: () => void;
}
function DetailHeader({ showPlayback, onPlayAll, onShuffleAll, onAdd }: DetailHeaderProps) {
  const t = useTheme();
  const styles = useStyles();
  if (!showPlayback && !onAdd) return null;
  return (
    <View style={styles.headerActions}>
      {showPlayback && (
        <>
          <Pressable onPress={onPlayAll} style={styles.headerBtn} hitSlop={8}>
            <Ionicons name="play" size={24} color={t.textPrimary} />
          </Pressable>
          <Pressable onPress={onShuffleAll} style={styles.headerBtn} hitSlop={8}>
            <Ionicons name="shuffle" size={24} color={t.textPrimary} />
          </Pressable>
        </>
      )}
      {onAdd && (
        <Pressable onPress={onAdd} style={styles.headerBtn} hitSlop={8}>
          <Ionicons name="add" size={26} color={t.textPrimary} />
        </Pressable>
      )}
    </View>
  );
}

function LoadingState() {
  const t = useTheme();
  const styles = useStyles();
  return (
    <View style={styles.center}>
      <ActivityIndicator color={t.accent} />
    </View>
  );
}

function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  const styles = useStyles();
  return (
    <View style={styles.center}>
      <EmptyState
        title="Couldn't open this playlist"
        description={message}
        action={<Button label="Retry" onPress={onRetry} />}
      />
    </View>
  );
}

interface PlaylistHeaderProps {
  name: string;
  trackCount: number;
  shade: number | undefined;
  onRepick: (shade: number) => void;
}
/** Fix list 70: the playlist's cover (repickable) above its tracks. */
function PlaylistHeader({ name, trackCount, shade, onRepick }: PlaylistHeaderProps) {
  const styles = useStyles();
  return (
    <View style={styles.header}>
      <CoverTile type="playlist" name={name} shade={shade} size={112} onRepick={onRepick} />
      <View style={styles.headerText}>
        <Text style={styles.headerName} numberOfLines={2}>{name}</Text>
        <Text style={styles.subtitle}>
          {trackCount === 1 ? '1 track' : `${trackCount} tracks`}
        </Text>
      </View>
    </View>
  );
}

function TracksEmpty() {
  const styles = useStyles();
  return (
    <View style={styles.empty}>
      <Text style={styles.emptyTxt}>No tracks in this playlist</Text>
    </View>
  );
}

interface TracksListProps {
  tracks: PlaylistTrackInfo[];
  albumShades: Record<string, number>;
  header: ReactElement;
  isOwner: boolean;
  onTapIndex: (idx: number) => void;
  onLongPress: (info: PlaylistTrackInfo) => void;
  onReorder: (data: PlaylistTrackInfo[]) => void;
}
function TracksList({
  tracks, albumShades, header, isOwner, onTapIndex, onLongPress, onReorder,
}: TracksListProps) {
  const styles = useStyles();
  // Non-owners can't reorder — render a plain list (no drag handles).
  if (!isOwner) {
    return (
      <FlatList
        data={tracks}
        keyExtractor={(t) => String(t.file_id)}
        renderItem={({ item, index }) => (
          <TrackRow
            info={item}
            albumShade={albumShades[trackAlbumCover(item).key]}
            onTap={() => onTapIndex(index)}
            onLongPress={() => onLongPress(item)}
          />
        )}
        ItemSeparatorComponent={() => <View style={styles.sep} />}
        ListHeaderComponent={header}
        ListEmptyComponent={<TracksEmpty />}
        contentContainerStyle={tracks.length === 0 ? styles.emptyContent : undefined}
      />
    );
  }

  const renderItem = ({ item, getIndex, drag, isActive }: RenderItemParams<PlaylistTrackInfo>) => (
    <TrackRow
      info={item}
      albumShade={albumShades[trackAlbumCover(item).key]}
      onTap={() => onTapIndex(getIndex() ?? -1)}
      onLongPress={() => onLongPress(item)}
      onDrag={drag}
      dragActive={isActive}
    />
  );

  return (
    <DraggableFlatList
      data={tracks}
      keyExtractor={(t) => String(t.file_id)}
      renderItem={renderItem}
      onDragEnd={({ data }) => onReorder(data)}
      ItemSeparatorComponent={() => <View style={styles.sep} />}
      ListHeaderComponent={header}
      ListEmptyComponent={<TracksEmpty />}
      contentContainerStyle={tracks.length === 0 ? styles.emptyContent : undefined}
    />
  );
}

export function PlaylistDetailScreen({ route, navigation }: PlaylistDetailScreenProps) {
  const t = useTheme();
  const styles = useStyles();
  const { playlistId, playlistName } = route.params;
  const { user } = useAuth();
  const { playTrack, insertNext, appendToQueue } = usePlayer();
  const { playlist, loading, error, refresh } = usePlaylistDetail(playlistId);
  const isOwner = playlist?.owner_id === user?.id;

  // Local copy of the track order so drag-reorder is optimistic; resynced
  // whenever the playlist is (re)fetched.
  const [items, setItems] = useState<PlaylistTrackInfo[]>([]);
  useEffect(() => {
    if (playlist) setItems(playlist.tracks);
  }, [playlist]);

  const tracks: Track[] = items.map(mediaApi.buildTrackFromPlaylist);
  const actions = usePlaylistActions(tracks, playTrack);
  const menu = useTrackMenu({ playlist, refresh, insertNext, appendToQueue });

  const [addOpen, setAddOpen] = useState(false);
  const playlistCover = useCoverShades('playlist', [coverKey({ id: playlistId })]);
  const albumCovers = useCoverShades(
    'album',
    items.filter((i) => !i.cover_art_url).map((i) => trackAlbumCover(i).key),
  );

  const onReorder = useCallback(
    async (data: PlaylistTrackInfo[]) => {
      setItems(data);
      try {
        await playlistsApi.update(playlistId, { track_order: data.map((t) => t.file_id) });
      } catch (e: unknown) {
        Alert.alert('Reorder failed', e instanceof Error ? e.message : 'Unknown error');
        void refresh();
      }
    },
    [playlistId, refresh],
  );

  useLayoutEffect(() => {
    navigation.setOptions({
      title: playlistName ?? playlist?.name ?? 'Playlist',
      headerRight: () => (
        <DetailHeader
          showPlayback={tracks.length > 0}
          onPlayAll={actions.playAll}
          onShuffleAll={actions.shuffleAll}
          onAdd={isOwner ? () => setAddOpen(true) : undefined}
        />
      ),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigation, playlistName, playlist?.name, tracks.length, isOwner]);

  if (loading && !playlist) return <LoadingState />;
  if (error || !playlist) {
    return (
      <ErrorState
        message={error ?? "It doesn't exist or isn't shared with you."}
        onRetry={() => void refresh()}
      />
    );
  }

  return (
    <View style={styles.container}>
      <TracksList
        tracks={items}
        albumShades={albumCovers.shades}
        header={
          <PlaylistHeader
            name={playlist.name}
            trackCount={items.length}
            shade={playlistCover.shades[coverKey({ id: playlistId })]}
            onRepick={(shade) => playlistCover.setShade(coverKey({ id: playlistId }), shade)}
          />
        }
        isOwner={isOwner}
        onTapIndex={actions.playTrackAt}
        onLongPress={menu.openFor}
        onReorder={onReorder}
      />
      <TrackActionMenu
        track={menu.menuTrack}
        isOwner={isOwner}
        onPlayNext={menu.onPlayNext}
        onAppend={menu.onAppend}
        onRemove={menu.onRemove}
        onClose={menu.close}
      />
      <AddTracksModal
        visible={addOpen}
        playlistId={playlistId}
        existingFileIds={new Set(items.map((t) => t.file_id))}
        onClose={() => setAddOpen(false)}
        onAdded={refresh}
      />
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: t.surfacePrimary,
  },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: t.surfaceTertiary },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: t.spaceLg, paddingVertical: 10 },
  rowActive: { backgroundColor: t.surfaceTertiary },
  cover: { width: 48, height: 48, borderRadius: t.radSm, marginRight: 12 },
  coverTile: { marginRight: 12 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: t.spaceLg,
    gap: t.spaceLg,
  },
  headerText: { flex: 1 },
  headerName: { color: t.textPrimary, fontSize: t.fontSizeLg, fontWeight: '600' },
  rowText: { flex: 1 },
  title: { color: t.textPrimary, fontSize: 15, fontWeight: '500' },
  subtitle: { color: t.textMuted, fontSize: 12, marginTop: 2 },
  duration: { color: t.textMuted, fontSize: 12, fontVariant: ['tabular-nums'], marginLeft: 8 },
  dragHandle: { paddingHorizontal: t.spaceSm, paddingVertical: t.spaceXs, marginLeft: 4 },
  dragHandleTxt: { color: t.textMuted, fontSize: 22, lineHeight: 22 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  emptyContent: { flexGrow: 1 },
  emptyTxt: { color: t.textMuted, fontSize: 16 },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  headerBtn: { paddingHorizontal: t.spaceMd, paddingVertical: 4 },
  headerGlyph: { color: t.textPrimary, fontSize: 18, lineHeight: 22 },
  menuBackdrop: {
    flex: 1,
    backgroundColor: OVERLAY_SCRIM,
    justifyContent: 'flex-end',
  },
  menuCard: { backgroundColor: t.surfaceTertiary, paddingHorizontal: t.spaceSm, paddingVertical: 8 },
  menuHeader: { color: t.textMuted, fontSize: 13, paddingHorizontal: t.spaceMd, paddingVertical: 8 },
  menuItem: { paddingVertical: t.spaceLg, paddingHorizontal: 12 },
  menuItemTxt: { color: t.textPrimary, fontSize: 16 },
  menuDestructive: { color: t.error },
  menuCancel: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: t.borderDefault,
    marginTop: t.spaceXs,
  },
  menuCancelTxt: { color: t.textMuted, fontSize: 16, textAlign: 'center' },
}));
