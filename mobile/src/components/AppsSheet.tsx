import { Modal, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { APP_TILES, appTileBadgeCount, type AppTile as AppTileData } from '../navigation/appTiles.ts';
import { AppTile } from './AppTile.tsx';
import { makeStyles } from '../theme/makeStyles.ts';
import { OVERLAY_SCRIM } from '../theme/constants.ts';

export interface AppsSheetProps {
  visible: boolean;
  onClose: () => void;
  onSelect: (tile: AppTileData) => void;
  notificationsUnread: number;
  inboxCount: number;
}

// Opened by the Apps tab (its tabPress is prevented). Same sheet shell as UploadSheet /
// CreateChannelSheet: backdrop tap and Android back close it.
export function AppsSheet({
  visible,
  onClose,
  onSelect,
  notificationsUnread,
  inboxCount,
}: AppsSheetProps) {
  const styles = useStyles();
  // Modal ignores SafeAreaView: keep the grid above the Android system-nav zone.
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Close apps">
        <Pressable
          style={[styles.sheet, { paddingBottom: Math.max(32, 16 + insets.bottom) }]}
          onPress={() => undefined}
        >
          <View style={styles.handle} />
          <Text style={styles.title}>Apps</Text>
          <View style={styles.grid}>
            {APP_TILES.map((tile) => (
              <AppTile
                key={tile.id}
                tile={tile}
                onPress={onSelect}
                badgeCount={appTileBadgeCount(tile, { notifications: notificationsUnread, inbox: inboxCount })}
                style={styles.cell}
              />
            ))}
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const useStyles = makeStyles((t) => ({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: OVERLAY_SCRIM },
  sheet: {
    backgroundColor: t.surfaceSecondary,
    padding: t.spaceLg,
    borderTopLeftRadius: t.radXl,
    borderTopRightRadius: t.radXl,
  },
  handle: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: t.borderDefault,
    marginBottom: t.spaceMd,
  },
  title: { color: t.textPrimary, fontSize: 18, fontWeight: '600', marginBottom: 12 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', rowGap: t.spaceMd },
  cell: { width: '25%' },
}));
