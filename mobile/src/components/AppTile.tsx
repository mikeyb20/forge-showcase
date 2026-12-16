import { Pressable, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { AppTile as AppTileData } from '../navigation/appTiles.ts';
import { formatUnreadBadge } from '../state/unreadBadge.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';

interface AppTileProps {
  tile: AppTileData;
  onPress: (tile: AppTileData) => void;
  badgeCount?: number;
  style?: StyleProp<ViewStyle>;
}

/** Icon + one-word label launcher tile, shared by the Apps sheet and Home's "Your apps" row. */
export function AppTile({ tile, onPress, badgeCount = 0, style }: AppTileProps) {
  const t = useTheme();
  const styles = useStyles();
  const badge = formatUnreadBadge(badgeCount);
  return (
    <Pressable
      onPress={() => onPress(tile)}
      accessibilityRole="button"
      accessibilityLabel={badge ? `${tile.label}, ${badge} unread` : tile.label}
      style={({ pressed }) => [styles.tile, pressed && styles.pressed, style]}
    >
      <View style={styles.iconWrap}>
        <Ionicons name={tile.icon} size={26} color={t.accent} />
        {badge !== null && (
          <View style={styles.badge}>
            <Text style={styles.badgeTxt}>{badge}</Text>
          </View>
        )}
      </View>
      <Text style={styles.label} numberOfLines={1} maxFontSizeMultiplier={1.3}>
        {tile.label}
      </Text>
    </Pressable>
  );
}

const useStyles = makeStyles((t) => ({
  tile: { alignItems: 'center', paddingVertical: t.spaceSm, borderRadius: t.radMd },
  pressed: { opacity: 0.6 },
  iconWrap: {
    width: 52,
    height: 52,
    borderRadius: t.radLg,
    backgroundColor: t.surfaceTertiary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badge: {
    position: 'absolute',
    top: -4,
    right: -6,
    minWidth: 20,
    height: 20,
    paddingHorizontal: 5,
    borderRadius: 10,
    backgroundColor: t.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeTxt: { color: t.onAccent, fontSize: 11, fontWeight: '700' },
  label: { color: t.textPrimary, fontSize: t.fontSizeXs, marginTop: 6 },
}));
