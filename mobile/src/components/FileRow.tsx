import { useRetryingImage } from '@forge/sdk-react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { imagesApi, isImageFile, formatBytes } from '@forge/sdk';
import type { FileRecord } from '@forge/sdk';
import { formatRelativeDate } from '../state/relativeDate.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import { Ionicons } from '@expo/vector-icons';

interface FileRowProps {
  file: FileRecord;
  onPress: (file: FileRecord) => void;
}

function iconForMime(mime: string | null): keyof typeof Ionicons.glyphMap {
  if (!mime) return 'document-outline';
  if (mime.startsWith('audio/')) return 'musical-notes-outline';
  if (mime.startsWith('video/')) return 'videocam-outline';
  if (mime.startsWith('image/')) return 'image-outline';
  return 'document-outline';
}

function FileRowIcon({ file }: { file: FileRecord }) {
  const t = useTheme();
  const styles = useStyles();
  // A thumbnail is made just after its upload, so a fresh photo may 404 for a moment.
  const thumb = useRetryingImage(imagesApi.thumbnailUrl(file.id));
  if (isImageFile(file) && !thumb.failed) {
    return (
      <Image
        source={{ uri: thumb.src }}
        style={styles.thumb}
        contentFit="cover"
        cachePolicy="memory-disk"
        recyclingKey={`thumb_${file.id}`}
        transition={120}
        onError={thumb.onError}
      />
    );
  }
  return (
    <View style={styles.icon}>
      <Ionicons name={iconForMime(file.mime_type)} size={22} color={t.textMuted} />
    </View>
  );
}

export function FileRow({ file, onPress }: FileRowProps) {
  const t = useTheme();
  const styles = useStyles();
  const date = formatRelativeDate(file.created_at);
  const subtitle = `${formatBytes(file.size_bytes)} · ${date}`;
  return (
    <Pressable
      onPress={() => onPress(file)}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
    >
      <FileRowIcon file={file} />
      <View style={styles.text}>
        <Text style={styles.name} numberOfLines={1}>
          {file.filename}
        </Text>
        <Text style={styles.sub} numberOfLines={1}>
          {subtitle}
        </Text>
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
  icon: { fontSize: 20, width: 32, color: t.textPrimary },
  thumb: { width: 32, height: 32, borderRadius: t.radSm, backgroundColor: t.surfaceTertiary },
  text: { flex: 1 },
  name: { color: t.textPrimary, fontSize: 16 },
  sub: { color: t.textMuted, fontSize: 12, marginTop: 2 },
}));
