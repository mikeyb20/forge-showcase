import { Image } from 'expo-image';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { usePlayer } from '@forge/sdk-react';
import { navigationRef } from '../navigation/navigationRef.ts';
import { trackTitle } from '@forge/sdk';
import { formatTrackSubtitle } from '../state/playerLabels.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../theme/useTheme.ts';

export function MiniPlayer() {
  const { currentTrack, isPlaying, togglePlay, nextTrack } = usePlayer();
  const t = useTheme();
  const styles = useStyles();
  if (!currentTrack) return null;

  // Hide the bar when the full-screen NowPlaying modal is on top.
  const route = navigationRef.isReady() ? navigationRef.getCurrentRoute() : undefined;
  if (route?.name === 'NowPlaying') return null;

  const openNowPlaying = () => {
    if (navigationRef.isReady()) navigationRef.navigate('NowPlaying');
  };

  return (
    <View style={styles.bar}>
      <Pressable style={styles.meta} onPress={openNowPlaying} hitSlop={6}>
        {currentTrack.coverArtUrl ? (
          <Image
            source={{ uri: currentTrack.coverArtUrl }}
            style={styles.cover}
            contentFit="cover"
            cachePolicy="memory-disk"
          />
        ) : (
          <View style={[styles.cover, styles.coverFallback]} />
        )}
        <View style={styles.text}>
          <Text style={styles.title} numberOfLines={1}>
            {trackTitle(currentTrack)}
          </Text>
          <Text style={styles.subtitle} numberOfLines={1}>
            {formatTrackSubtitle(currentTrack)}
          </Text>
        </View>
      </Pressable>
      <Pressable style={styles.btn} onPress={togglePlay} hitSlop={10}>
        <Ionicons name={isPlaying ? 'pause' : 'play'} size={24} color={t.textPrimary} />
      </Pressable>
      <Pressable style={styles.btn} onPress={nextTrack} hitSlop={10}>
        <Ionicons name="play-skip-forward" size={22} color={t.textPrimary} />
      </Pressable>
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 56,
    backgroundColor: t.surfaceSecondary,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: t.surfaceTertiary,
    paddingHorizontal: t.spaceMd,
  },
  meta: { flex: 1, flexDirection: 'row', alignItems: 'center' },
  cover: { width: 40, height: 40, borderRadius: t.radSm, marginRight: 12 },
  coverFallback: { backgroundColor: t.surfaceTertiary },
  text: { flex: 1 },
  title: { color: t.textPrimary, fontSize: 14, fontWeight: '600' },
  subtitle: { color: t.textSecondary, fontSize: 12, marginTop: 2 },
  btn: { paddingHorizontal: t.spaceMd, paddingVertical: 8 },
  glyph: { color: t.textPrimary, fontSize: 22, lineHeight: 24 },
}));
