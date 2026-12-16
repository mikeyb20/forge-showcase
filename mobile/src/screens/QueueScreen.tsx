import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Image } from 'expo-image';
import DraggableFlatList, {
  type RenderItemParams,
} from 'react-native-draggable-flatlist';
import type { Track } from '@forge/sdk';
import { usePlayer } from '@forge/sdk-react';
import { trackTitle } from '@forge/sdk';
import { formatTrackSubtitle } from '../state/playerLabels.ts';
import type { QueueScreenProps } from '../navigation/types.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import { Ionicons } from '@expo/vector-icons';
import { padForClip } from '../state/textPad.ts';
import { EmptyState } from '../components/ui/EmptyState.tsx';

interface QueueRowProps {
  item: Track;
  drag: () => void;
  isActive: boolean;
  isCurrent: boolean;
  isShuffled: boolean;
  onTap: () => void;
}

function QueueRow({ item, drag, isActive, isCurrent, isShuffled, onTap }: QueueRowProps) {
  const t = useTheme();
  const styles = useStyles();
  return (
    <Pressable
      onPress={onTap}
      onLongPress={isShuffled ? undefined : drag}
      delayLongPress={150}
      style={[styles.row, isActive && styles.rowActive]}
    >
      <View style={styles.indicator}>
        {isCurrent ? <Ionicons name="play" size={14} color={t.accent} /> : null}
      </View>
      {item.coverArtUrl ? (
        <Image
          source={{ uri: item.coverArtUrl }}
          style={styles.cover}
          contentFit="cover"
          cachePolicy="memory-disk"
        />
      ) : (
        <View style={[styles.cover, styles.coverFallback]} />
      )}
      <View style={styles.text}>
        <Text style={[styles.title, isCurrent && styles.titleCurrent]} numberOfLines={1}>
          {trackTitle(item)}
        </Text>
        <Text style={styles.subtitle} numberOfLines={1}>
          {formatTrackSubtitle(item)}
        </Text>
      </View>
      {!isShuffled && (
        <View style={styles.handle}>
          <Ionicons name="reorder-three" size={24} color={t.textMuted} />
        </View>
      )}
    </Pressable>
  );
}

export function QueueScreen({ navigation }: QueueScreenProps) {
  // Modal screens draw under the status bar — keep the top bar below it.
  const insets = useSafeAreaInsets();
  const t = useTheme();
  const styles = useStyles();
  const { queue, queueIndex, isShuffled, playQueueIndex, reorderQueue } = usePlayer();

  const renderItem = (params: RenderItemParams<Track>) => {
    const idx = params.getIndex() ?? -1;
    return (
      <QueueRow
        item={params.item}
        drag={params.drag}
        isActive={params.isActive}
        isCurrent={idx === queueIndex}
        isShuffled={isShuffled}
        onTap={() => playQueueIndex(idx)}
      />
    );
  };

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <View style={styles.topBar}>
        <Pressable onPress={() => navigation.goBack()} hitSlop={12} style={styles.topBtn}>
          <Text style={styles.topBtnTxt}>{padForClip('Done')}</Text>
        </Pressable>
        <Text style={styles.topLabel}>Queue</Text>
        <View style={styles.topBtn} />
      </View>
      {isShuffled && (
        <View style={styles.banner}>
          <Text style={styles.bannerTxt}>{padForClip('Disable shuffle to reorder')}</Text>
        </View>
      )}
      {queue.length === 0 ? (
        <EmptyState title="Queue is empty" description="Play something to build a queue." />
      ) : (
        <DraggableFlatList
          data={queue}
          keyExtractor={(t, i) => `${t.fileId}_${i}`}
          renderItem={renderItem}
          onDragEnd={({ from, to }) => reorderQueue(from, to)}
        />
      )}
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceMd,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: t.borderDefault,
  },
  topBtn: { minWidth: 60, padding: 4 },
  topBtnTxt: { color: t.textPrimary, fontSize: 15 },
  topLabel: { color: t.textPrimary, fontSize: 16, fontWeight: '600' },
  banner: { backgroundColor: `${t.warning}20`, paddingHorizontal: t.spaceLg, paddingVertical: 8 },
  bannerTxt: { color: t.warning, fontSize: 13 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  emptyTxt: { color: t.textMuted, fontSize: 16 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: t.spaceMd,
    paddingVertical: t.spaceMd,
    backgroundColor: t.surfacePrimary,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: t.borderSubtle,
  },
  rowActive: { backgroundColor: t.surfaceTertiary },
  indicator: { width: 20, alignItems: 'center' },
  indicatorTxt: { color: t.accent, fontSize: 16 },
  cover: { width: 44, height: 44, borderRadius: t.radSm, marginHorizontal: 8 },
  coverFallback: { backgroundColor: t.surfaceTertiary },
  text: { flex: 1 },
  title: { color: t.textPrimary, fontSize: 15 },
  titleCurrent: { color: t.accent, fontWeight: '600' },
  subtitle: { color: t.textMuted, fontSize: 12, marginTop: 2 },
  handle: { paddingHorizontal: 8 },
  handleTxt: { color: t.textMuted, fontSize: 22 },
}));
