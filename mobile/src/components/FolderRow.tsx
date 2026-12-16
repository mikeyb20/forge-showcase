import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { Folder, SharedFolder } from '@forge/sdk';
import { makeStyles } from '../theme/makeStyles.ts';
import { CoverTile } from './ui/CoverTile.tsx';

interface FolderRowProps {
  folder: Folder | SharedFolder;
  /** Saved cover shade (fix list 70); undefined until loaded (shade 0 shows). */
  shade?: number;
  isShared?: boolean;
  onPress: (folder: Folder | SharedFolder) => void;
}

function isSharedFolder(f: Folder | SharedFolder): f is SharedFolder {
  return (f as SharedFolder).owner_username !== undefined;
}

export function FolderRow({ folder, shade, isShared, onPress }: FolderRowProps) {
  const styles = useStyles();
  const sharedBy = isShared && isSharedFolder(folder) ? folder.owner_username : null;
  return (
    <Pressable
      onPress={() => onPress(folder)}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
    >
      {/* Fix list 70: folders have no image, so each gets its saved placeholder cover. */}
      <CoverTile type="folder" name={folder.name} shade={shade} size={36} style={styles.icon} />
      <View style={styles.text}>
        <Text style={styles.name} numberOfLines={1}>
          {folder.name}
        </Text>
        {sharedBy !== null && (
          <Text style={styles.sub} numberOfLines={1}>
            Shared by {sharedBy}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

const useStyles = makeStyles((t) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceLg,
    backgroundColor: t.surfacePrimary,
  },
  rowPressed: { backgroundColor: t.surfaceSecondary },
  icon: { marginRight: t.spaceMd },
  text: { flex: 1 },
  name: { color: t.textPrimary, fontSize: 16 },
  sub: { color: t.textMuted, fontSize: 12, marginTop: 2 },
}));
