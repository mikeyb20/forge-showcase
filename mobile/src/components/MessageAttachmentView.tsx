import { useRetryingImage } from '@forge/sdk-react';
import { Pressable, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { imagesApi, isImageFile, formatBytes } from '@forge/sdk';
import type { MessageAttachment } from '@forge/sdk';
import { makeStyles } from '../theme/makeStyles.ts';
import { attachmentToFileRecord } from '../state/chatAttachment.ts';
import { Ionicons } from '@expo/vector-icons';

function iconForMime(mime: string): keyof typeof Ionicons.glyphMap {
  if (!mime) return 'document-outline';
  if (mime.startsWith('audio/')) return 'musical-notes-outline';
  if (mime.startsWith('video/')) return 'videocam-outline';
  if (mime.startsWith('image/')) return 'image-outline';
  return 'document-outline';
}

interface MessageAttachmentViewProps {
  attachment: MessageAttachment;
  ownerId: number;
  createdAt: string;
  onOpen: (fileId: number) => void;
}

export function MessageAttachmentView({
  attachment,
  ownerId,
  createdAt,
  onOpen,
}: MessageAttachmentViewProps) {
  const styles = useStyles();
  const thumb = useRetryingImage(imagesApi.thumbnailUrl(attachment.fileId));
  const file = attachmentToFileRecord(attachment, ownerId, createdAt);

  if (isImageFile(file) && !thumb.failed) {
    return (
      <Pressable onPress={() => onOpen(attachment.fileId)} style={styles.thumbWrap}>
        <Image
          source={{ uri: thumb.src }}
          style={styles.thumb}
          contentFit="cover"
          cachePolicy="memory-disk"
          recyclingKey={`att_${attachment.fileId}`}
          transition={120}
          onError={thumb.onError}
        />
      </Pressable>
    );
  }

  return (
    <Pressable onPress={() => onOpen(attachment.fileId)} style={styles.chip}>
      <Text style={styles.chipIcon}>{iconForMime(attachment.mimeType)}</Text>
      <View style={styles.chipText}>
        <Text numberOfLines={1} style={styles.chipName}>
          {attachment.filename}
        </Text>
        <Text style={styles.chipSize}>{formatBytes(attachment.sizeBytes)}</Text>
      </View>
    </Pressable>
  );
}

const useStyles = makeStyles((t) => ({
  thumbWrap: { marginTop: 6 },
  thumb: { width: 180, height: 180, borderRadius: t.radLg, backgroundColor: t.surfaceTertiary },
  chip: {
    marginTop: t.spaceSm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: t.spaceSm,
    paddingHorizontal: t.spaceMd,
    paddingVertical: t.spaceSm,
    borderRadius: t.radMd,
    backgroundColor: t.surfaceTertiary,
  },
  chipIcon: { fontSize: 20 },
  chipText: { flex: 1, minWidth: 0 },
  chipName: { color: t.textPrimary, fontSize: 14 },
  chipSize: { color: t.textMuted, fontSize: 12, marginTop: 2 },
}));
