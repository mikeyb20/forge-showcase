import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  ScrollView,
  Text,
  View,
  useWindowDimensions,
  type TextStyle,
} from 'react-native';
import { Image } from 'expo-image';
import { imagesApi } from '@forge/sdk';
import type { ImageMetadata } from '@forge/sdk';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import type { PhotoDetailScreenProps } from '../navigation/types.ts';

export function PhotoDetailScreen({ route }: PhotoDetailScreenProps) {
  const { fileId } = route.params;
  const styles = useStyles();
  const t = useTheme();
  const { width } = useWindowDimensions();
  const [meta, setMeta] = useState<ImageMetadata | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    imagesApi
      .getImageMeta(fileId)
      .then((m) => {
        if (active) setMeta(m);
      })
      .catch(() => {
        /* metadata is best-effort */
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fileId]);

  const dims = meta?.width && meta?.height ? `${meta.width} × ${meta.height}` : null;
  const camera = [meta?.cameraMake, meta?.cameraModel].filter(Boolean).join(' ') || null;
  const taken = meta?.takenAt ? new Date(meta.takenAt).toLocaleString() : null;

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Image
        source={{ uri: imagesApi.fullImageUrl(fileId) }}
        style={[styles.image, { width: width - 32, height: width - 32 }]}
        contentFit="contain"
        cachePolicy="memory-disk"
        recyclingKey={`full_${fileId}`}
      />
      {loading && <ActivityIndicator color={t.textPrimary} style={styles.spin} />}
      {dims && <MetadataRow label="Dimensions" value={dims} styles={styles} />}
      {camera && <MetadataRow label="Camera" value={camera} styles={styles} />}
      {taken && <MetadataRow label="Captured" value={taken} styles={styles} />}
    </ScrollView>
  );
}

function MetadataRow({
  label,
  value,
  styles,
}: {
  label: string;
  value: string;
  styles: ReturnType<typeof useStyles>;
}) {
  return (
    <View style={styles.metaRow}>
      <Text style={styles.metaLabel}>{label}</Text>
      <Text style={styles.metaValue}>{value}</Text>
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  content: { padding: 16 },
  image: { borderRadius: t.radMd, backgroundColor: t.surfaceSecondary, alignSelf: 'center' },
  spin: { marginVertical: 16 },
  metaRow: { paddingVertical: t.spaceMd, borderBottomWidth: 1, borderBottomColor: t.borderSubtle },
  metaLabel: {
    color: t.textMuted,
    fontSize: t.fontSizeXs,
    marginBottom: t.spaceXs,
    textTransform: 'uppercase' as TextStyle['textTransform'],
  },
  metaValue: { color: t.textPrimary, fontSize: t.fontSizeMd },
}));
