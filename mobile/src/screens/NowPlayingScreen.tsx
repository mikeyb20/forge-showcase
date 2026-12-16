import { useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  PanResponder,
  Pressable,
  Text,
  View,
  useWindowDimensions,
  type DimensionValue,
  type LayoutChangeEvent,
} from 'react-native';
import { Image } from 'expo-image';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import type { Track } from '@forge/sdk';
import { usePlayer } from '@forge/sdk-react';
import { formatTrackTime, trackTitle } from '@forge/sdk';
import { formatTrackSubtitle } from '../state/playerLabels.ts';
import { useTheme } from '../theme/useTheme.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import type { NowPlayingScreenProps } from '../navigation/types.ts';
import { padForClip } from '../state/textPad.ts';
import { ForgeDeck } from '../components/ForgeDeck.tsx';

interface NowPlayingLayout {
  compact: boolean;
  coverSize: number;
  deckHeight: number;
}

/**
 * Size the cover so cover + deck + controls fit one screen: on short phones
 * (360×640) the gaps tighten and the cover gives up height; on tall ones it
 * stays at its 320 cap and the deck grows a little.
 */
function nowPlayingLayout(width: number, height: number, insetTop: number, insetBottom: number): NowPlayingLayout {
  const compact = height < 760;
  const deckHeight = compact ? 72 : 96;
  // Everything except the cover, the deck screen and the safe-area insets: top
  // bar, a two-line title block, the deck's clock row and bezel, scrubber,
  // transport and the gaps between them (summed from the styles below; not yet
  // checked on a device).
  const fixed = compact ? 365 : 425;
  const byHeight = height - insetTop - insetBottom - fixed - deckHeight;
  const coverSize = Math.max(120, Math.min(width - 64, 320, byHeight));
  return { compact, coverSize, deckHeight };
}

interface TopBarProps {
  onClose: () => void;
  onOpenQueue: () => void;
}
function TopBar({ onClose, onOpenQueue }: TopBarProps) {
  const t = useTheme();
  const styles = useStyles();
  return (
    <View style={styles.topBar}>
      <Pressable onPress={onClose} hitSlop={12} style={styles.topBtn}>
        <Ionicons name="chevron-down" size={26} color={t.textPrimary} />
      </Pressable>
      <Text style={styles.topLabel}>Now Playing</Text>
      <Pressable onPress={onOpenQueue} hitSlop={12} style={styles.topBtn}>
        <Text style={styles.topBtnTxt}>{padForClip('Queue')}</Text>
      </Pressable>
    </View>
  );
}

function NowPlayingCover({ url, size }: { url: string | null; size: number }) {
  const t = useTheme();
  const styles = useStyles();
  const box = { width: size, height: size };
  if (url) {
    return (
      <Image
        source={{ uri: url }}
        style={[styles.cover, box]}
        contentFit="cover"
        cachePolicy="memory-disk"
      />
    );
  }
  return (
    <View style={[styles.cover, styles.coverFallback, box]}>
      <Ionicons name="musical-notes" size={Math.round(size / 5)} color={t.textMuted} />
    </View>
  );
}

interface ScrubberProps {
  currentTime: number;
  duration: number;
  onSeek: (seconds: number) => void;
  compact: boolean;
}
function Scrubber({ currentTime, duration, onSeek, compact }: ScrubberProps) {
  const styles = useStyles();
  const [scrubbing, setScrubbing] = useState(false);
  const [scrubFraction, setScrubFraction] = useState(0);
  // Refs so the PanResponder (created once) always reads current values.
  const trackWidthRef = useRef(0);
  const durationRef = useRef(duration);
  durationRef.current = duration;
  const scrubFractionRef = useRef(0);

  // Positions are percentage-based, so a layout change needs no re-render —
  // we only stash the measured width for the gesture math.
  const onLayout = (e: LayoutChangeEvent) => {
    trackWidthRef.current = e.nativeEvent.layout.width;
  };

  const fractionFromX = (x: number): number => {
    const w = trackWidthRef.current;
    if (w <= 0) return 0;
    return Math.max(0, Math.min(1, x / w));
  };

  const setFraction = (x: number) => {
    const f = fractionFromX(x);
    scrubFractionRef.current = f;
    setScrubFraction(f);
  };

  // Drag-to-seek: track the finger live and commit the seek on release. A plain
  // tap is a grant+release with no move, so tap-to-seek still works.
  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: (e) => {
          if (durationRef.current <= 0) return;
          setScrubbing(true);
          setFraction(e.nativeEvent.locationX);
        },
        onPanResponderMove: (e) => {
          if (durationRef.current <= 0) return;
          setFraction(e.nativeEvent.locationX);
        },
        onPanResponderRelease: () => {
          if (durationRef.current > 0) onSeek(scrubFractionRef.current * durationRef.current);
          setScrubbing(false);
        },
        onPanResponderTerminate: () => setScrubbing(false),
      }),
    [onSeek],
  );

  const liveProgress = duration > 0 ? Math.max(0, Math.min(1, currentTime / duration)) : 0;
  const progress = scrubbing ? scrubFraction : liveProgress;
  const leftLabel = scrubbing ? scrubFraction * duration : currentTime;
  const pct: DimensionValue = `${progress * 100}%`;

  return (
    <View style={[styles.scrubWrap, compact && styles.scrubWrapCompact]}>
      <View style={styles.scrubTrack} onLayout={onLayout} {...panResponder.panHandlers}>
        <View style={styles.scrubFill} />
        <View style={[styles.scrubProgress, { width: pct }]} />
        <View style={[styles.scrubThumb, scrubbing && styles.scrubThumbActive, { left: pct }]} />
      </View>
      <View style={styles.timeRow}>
        <Text style={styles.timeTxt}>{padForClip(formatTrackTime(leftLabel))}</Text>
        <Text style={styles.timeTxt}>{padForClip(formatTrackTime(duration || null))}</Text>
      </View>
    </View>
  );
}

interface TransportProps {
  compact: boolean;
  isPlaying: boolean;
  isBuffering: boolean;
  isShuffled: boolean;
  isRepeatOne: boolean;
  isRepeatActive: boolean;
  onShuffle: () => void;
  onPrev: () => void;
  onPlayPause: () => void;
  onNext: () => void;
  onRepeat: () => void;
}
function Transport(p: TransportProps) {
  const t = useTheme();
  const styles = useStyles();
  const idle = t.textSecondary;
  return (
    <View style={[styles.transport, p.compact && styles.transportCompact]}>
      <Pressable onPress={p.onShuffle} hitSlop={10} style={styles.txBtn}>
        <Ionicons name="shuffle" size={26} color={p.isShuffled ? t.accent : idle} />
      </Pressable>
      <Pressable onPress={p.onPrev} hitSlop={10} style={styles.txBtn}>
        <Ionicons name="play-skip-back" size={26} color={idle} />
      </Pressable>
      <Pressable onPress={p.onPlayPause} hitSlop={10} style={[styles.txBtn, styles.playBtn]}>
        {p.isBuffering ? (
          <ActivityIndicator color={t.surfacePrimary} />
        ) : (
          <Ionicons name={p.isPlaying ? 'pause' : 'play'} size={30} color={t.surfacePrimary} />
        )}
      </Pressable>
      <Pressable onPress={p.onNext} hitSlop={10} style={styles.txBtn}>
        <Ionicons name="play-skip-forward" size={26} color={idle} />
      </Pressable>
      <Pressable onPress={p.onRepeat} hitSlop={10} style={styles.txBtn}>
        <View>
          <Ionicons name="repeat" size={26} color={p.isRepeatActive ? t.accent : idle} />
          {p.isRepeatOne && <Text style={styles.repeatOneBadge}>1</Text>}
        </View>
      </Pressable>
    </View>
  );
}

function NoTrackEmpty({ onClose }: { onClose: () => void }) {
  const styles = useStyles();
  return (
    <View style={styles.center}>
      <Text style={styles.empty}>{padForClip('Nothing playing')}</Text>
      <Pressable onPress={onClose} style={styles.closeBtn}>
        <Text style={styles.closeTxt}>{padForClip('Close')}</Text>
      </Pressable>
    </View>
  );
}

export function NowPlayingScreen({ navigation }: NowPlayingScreenProps) {
  const styles = useStyles();
  // Modal screens draw under the status bar — keep the top bar below it.
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const player = usePlayer();
  if (!player.currentTrack) return <NoTrackEmpty onClose={() => navigation.goBack()} />;
  const track: Track = player.currentTrack;
  const layout = nowPlayingLayout(width, height, insets.top, insets.bottom);
  const { compact } = layout;
  return (
    <View style={[styles.container, { paddingTop: 16 + insets.top, paddingBottom: insets.bottom }]}>
      <TopBar
        onClose={() => navigation.goBack()}
        onOpenQueue={() => navigation.navigate('Queue')}
      />
      <View style={[styles.coverWrap, compact && styles.coverWrapCompact]}>
        <NowPlayingCover url={track.coverArtUrl} size={layout.coverSize} />
      </View>
      <View style={[styles.metaWrap, compact && styles.metaWrapCompact]}>
        <Text style={styles.title} numberOfLines={2}>{trackTitle(track)}</Text>
        <Text style={styles.subtitle} numberOfLines={1}>{formatTrackSubtitle(track)}</Text>
      </View>
      {player.playbackError ? (
        <Text style={styles.playbackError} numberOfLines={2}>
          {padForClip(player.playbackError)}
        </Text>
      ) : null}
      <View style={[styles.deckWrap, compact && styles.deckWrapCompact]}>
        <ForgeDeck
          fileId={track.fileId}
          currentTime={player.currentTime}
          duration={player.duration}
          isPlaying={player.isPlaying}
          screenHeight={layout.deckHeight}
        />
      </View>
      <Scrubber
        currentTime={player.currentTime}
        duration={player.duration}
        onSeek={player.seekTo}
        compact={compact}
      />
      <Transport
        compact={compact}
        isPlaying={player.isPlaying}
        isBuffering={player.isBuffering}
        isShuffled={player.isShuffled}
        isRepeatOne={player.repeatMode === 'one'}
        isRepeatActive={player.repeatMode !== 'off'}
        onShuffle={player.toggleShuffle}
        onPrev={player.prevTrack}
        onPlayPause={player.togglePlay}
        onNext={player.nextTrack}
        onRepeat={player.cycleRepeat}
      />
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary, paddingHorizontal: 24 },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: t.surfacePrimary,
    gap: t.spaceLg,
  },
  empty: { color: t.textMuted, fontSize: 15 },
  playbackError: { color: t.error, fontSize: 13, textAlign: 'center', marginTop: 8 },
  closeBtn: {
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceMd,
    backgroundColor: t.surfaceTertiary,
    borderRadius: t.radSm,
  },
  closeTxt: { color: t.textPrimary },
  topBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  topBtn: { padding: 8 },
  topBtnTxt: { color: t.textPrimary, fontSize: 14 },
  topLabel: { color: t.textMuted, fontSize: 12, fontWeight: '600', letterSpacing: 1 },
  coverWrap: { alignItems: 'center', marginTop: 24 },
  coverWrapCompact: { marginTop: t.spaceMd },
  cover: {
    borderRadius: t.radMd,
    alignItems: 'center',
    justifyContent: 'center',
  },
  coverFallback: { backgroundColor: t.surfaceTertiary },
  metaWrap: { marginTop: t.space2xl, alignItems: 'center' },
  metaWrapCompact: { marginTop: t.spaceLg },
  deckWrap: { marginTop: t.spaceXl },
  deckWrapCompact: { marginTop: t.spaceMd },
  title: { color: t.textPrimary, fontSize: 22, fontWeight: '700', textAlign: 'center' },
  subtitle: { color: t.textMuted, fontSize: 15, marginTop: t.spaceSm, textAlign: 'center' },
  scrubWrap: { marginTop: t.spaceXl },
  scrubWrapCompact: { marginTop: t.spaceSm },
  scrubTrack: { height: 24, justifyContent: 'center' },
  scrubFill: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 4,
    backgroundColor: t.surfaceTertiary,
    borderRadius: 2,
  },
  scrubProgress: {
    position: 'absolute',
    left: 0,
    height: 4,
    backgroundColor: t.accent,
    borderRadius: 2,
  },
  scrubThumb: {
    position: 'absolute',
    width: 14,
    height: 14,
    marginLeft: -7,
    borderRadius: 7,
    backgroundColor: t.textPrimary,
  },
  scrubThumbActive: {
    transform: [{ scale: 1.3 }],
  },
  timeRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 },
  timeTxt: { color: t.textMuted, fontSize: 12, fontVariant: ['tabular-nums'] },
  transport: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: t.space2xl,
    paddingHorizontal: t.spaceSm,
  },
  transportCompact: { marginTop: t.spaceMd },
  txBtn: { padding: 10 },
  playBtn: {
    backgroundColor: t.textPrimary,
    width: 64,
    height: 64,
    borderRadius: t.radFull,
    alignItems: 'center',
    justifyContent: 'center',
  },
  repeatOneBadge: {
    position: 'absolute',
    top: -4,
    right: -7,
    color: t.accent,
    fontSize: 11,
    fontWeight: '700',
  },
}));
