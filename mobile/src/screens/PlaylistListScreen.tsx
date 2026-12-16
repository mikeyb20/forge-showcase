import { useCallback, useLayoutEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { coverKey, playlistsApi, type PlaylistSummary, type Track } from '@forge/sdk';
import { usePlayer } from '@forge/sdk-react';
import { navigationRef } from '../navigation/navigationRef.ts';
import { trackTitle } from '@forge/sdk';
import { formatPlaylistSubtitle, formatTrackSubtitle } from '../state/playerLabels.ts';
import type { PlaylistListScreenProps } from '../navigation/types.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import { NamePromptModal } from '../components/ui/NamePromptModal.tsx';
import { HeaderIconButton } from '../components/ui/HeaderIconButton.tsx';
import { padForClip } from '../state/textPad.ts';
import { EmptyState as EmptyStateUI } from '../components/ui/EmptyState.tsx';
import { Button } from '../components/ui/Button.tsx';
import { Skeleton } from '../components/ui/Skeleton.tsx';
import { CoverTile } from '../components/ui/CoverTile.tsx';
import { useCoverShades } from '@forge/sdk-react';

interface PlaylistsListState {
  items: PlaylistSummary[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

function usePlaylistsList(): PlaylistsListState {
  const [items, setItems] = useState<PlaylistSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setItems(await playlistsApi.list());
      setError(null);
    } catch (e: unknown) {
      // Shown as an error state in place of the list (never an endless spinner or a pop-up).
      setError(e instanceof Error ? e.message : 'Unknown error');
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(useCallback(() => { void refresh(); }, [refresh]));

  return { items, loading, error, refresh };
}

interface CreatePlaylistApi {
  open: boolean;
  setOpen: (v: boolean) => void;
  name: string;
  setName: (s: string) => void;
  creating: boolean;
  submit: () => Promise<void>;
}

function useCreatePlaylist(refresh: () => Promise<void>): CreatePlaylistApi {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);

  const submit = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setCreating(true);
    try {
      await playlistsApi.create(trimmed);
      setName('');
      setOpen(false);
      await refresh();
    } catch (e: unknown) {
      Alert.alert('Create failed', e instanceof Error ? e.message : 'Unknown error');
    } finally {
      setCreating(false);
    }
  };

  return { open, setOpen, name, setName, creating, submit };
}

interface NowPlayingHeaderProps {
  track: Track | null;
  onPress: () => void;
}
function NowPlayingHeader({ track, onPress }: NowPlayingHeaderProps) {
  const styles = useStyles();
  if (!track) return null;
  return (
    <Pressable onPress={onPress} style={styles.nowPlaying}>
      {track.coverArtUrl ? (
        <Image
          source={{ uri: track.coverArtUrl }}
          style={styles.npCover}
          contentFit="cover"
          cachePolicy="memory-disk"
        />
      ) : (
        <View style={[styles.npCover, styles.coverFallback]} />
      )}
      <View style={styles.npText}>
        <Text style={styles.npLabel}>NOW PLAYING</Text>
        <Text style={styles.npTitle} numberOfLines={1}>{trackTitle(track)}</Text>
        <Text style={styles.npSubtitle} numberOfLines={1}>{formatTrackSubtitle(track)}</Text>
      </View>
    </Pressable>
  );
}

function AllTracksRow({ onPress }: { onPress: () => void }) {
  const t = useTheme();
  const styles = useStyles();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => [styles.allTracks, pressed && styles.allTracksPressed]}
    >
      <View style={styles.allTracksIcon}>
        <Ionicons name="musical-notes" size={22} color={t.accent} />
      </View>
      <View style={styles.npText}>
        <Text style={styles.name}>All tracks</Text>
        <Text style={styles.sub}>Every song in your library</Text>
      </View>
      <Ionicons name="chevron-forward" size={18} color={t.textMuted} />
    </Pressable>
  );
}

interface PlaylistRowProps {
  playlist: PlaylistSummary;
  shade: number | undefined;
  onPress: () => void;
}
function PlaylistRow({ playlist, shade, onPress }: PlaylistRowProps) {
  const styles = useStyles();
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.row, pressed && styles.allTracksPressed]}>
      {/* Fix list 70: playlists have no art, so each gets its saved placeholder cover. */}
      <CoverTile type="playlist" name={playlist.name} shade={shade} size={44} />
      <View style={styles.rowText}>
        <Text style={styles.name} numberOfLines={1}>{playlist.name}</Text>
        <Text style={styles.sub} numberOfLines={1}>{formatPlaylistSubtitle(playlist)}</Text>
      </View>
    </Pressable>
  );
}

function EmptyState({ onCreate }: { onCreate: () => void }) {
  return (
    <EmptyStateUI
      title="No playlists yet"
      description="Create your first playlist to start listening."
      action={<Button label="New playlist" onPress={onCreate} />}
    />
  );
}

export function PlaylistListScreen({ navigation }: PlaylistListScreenProps) {
  const t = useTheme();
  const styles = useStyles();
  const { items, loading, error, refresh } = usePlaylistsList();
  const { shades } = useCoverShades('playlist', items.map((p) => coverKey(p)));
  const create = useCreatePlaylist(refresh);
  const { currentTrack } = usePlayer();

  useLayoutEffect(() => {
    navigation.setOptions({
      headerRight: () => (
        <HeaderIconButton
          icon="add"
          accessibilityLabel="New playlist"
          onPress={() => create.setOpen(true)}
        />
      ),
    });
  }, [navigation, create]);

  const openNowPlaying = () => {
    if (navigationRef.isReady()) navigationRef.navigate('NowPlaying');
  };

  if (error && items.length === 0) {
    return (
      <View style={[styles.container, styles.center]}>
        <EmptyStateUI
          title="Couldn't load playlists"
          description={error}
          action={<Button label="Retry" onPress={() => void refresh()} />}
        />
      </View>
    );
  }

  if (loading && items.length === 0) {
    return (
      <View style={styles.container}>
        <View style={styles.skeletonWrap}>
          <Skeleton lines={6} height={48} />
        </View>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <FlatList
        data={items}
        keyExtractor={(p) => String(p.id)}
        ListHeaderComponent={
          <>
            <NowPlayingHeader track={currentTrack} onPress={openNowPlaying} />
            <AllTracksRow onPress={() => navigation.push('AllTracks')} />
          </>
        }
        renderItem={({ item }) => (
          <PlaylistRow
            playlist={item}
            shade={shades[String(item.id)]}
            onPress={() =>
              navigation.push('PlaylistDetail', { playlistId: item.id, playlistName: item.name })
            }
          />
        )}
        ItemSeparatorComponent={() => <View style={styles.sep} />}
        ListEmptyComponent={loading ? null : <EmptyState onCreate={() => create.setOpen(true)} />}
        contentContainerStyle={items.length === 0 ? styles.emptyContent : undefined}
      />
      <NamePromptModal
        title="New playlist"
        visible={create.open}
        name={create.name}
        busy={create.creating}
        onChangeName={create.setName}
        onSubmit={create.submit}
        onClose={() => create.setOpen(false)}
      />
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  skeletonWrap: { padding: 16 },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: t.surfaceTertiary },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: t.spaceMd,
    paddingHorizontal: 16,
  },
  center: { justifyContent: 'center' },
  name: { color: t.textPrimary, fontSize: 16, fontWeight: '500' },
  sub: { color: t.textMuted, fontSize: 13, marginTop: 4 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  emptyContent: { flexGrow: 1 },
  emptyTxt: { color: t.textMuted, fontSize: 16, marginBottom: 16 },
  createBtn: {
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceMd,
    borderRadius: t.radMd,
    backgroundColor: t.accent,
  },
  createTxt: { color: t.onAccent, fontSize: 15, fontWeight: '500' },
  addBtn: { paddingHorizontal: 8 },
  addTxt: { color: t.textPrimary, fontSize: 28, fontWeight: '300', lineHeight: 30 },
  nowPlaying: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceMd,
    backgroundColor: t.surfaceSecondary,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: t.borderDefault,
  },
  allTracks: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 64,
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceMd,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: t.borderDefault,
  },
  allTracksPressed: { backgroundColor: t.surfaceSecondary },
  allTracksIcon: {
    width: 48,
    height: 48,
    borderRadius: t.radSm,
    marginRight: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: t.accentMuted,
  },
  npCover: { width: 48, height: 48, borderRadius: t.radSm, marginRight: 12 },
  coverFallback: { backgroundColor: t.surfaceTertiary },
  npText: { flex: 1 },
  rowText: { flex: 1, marginLeft: t.spaceMd },
  npLabel: { color: t.textMuted, fontSize: 10, fontWeight: '600', letterSpacing: 1 },
  npTitle: { color: t.textPrimary, fontSize: 15, fontWeight: '600', marginTop: 2 },
  npSubtitle: { color: t.textMuted, fontSize: 12, marginTop: 1 },
}));
