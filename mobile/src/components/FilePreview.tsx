import { useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { useVideoPlayer, VideoView } from 'expo-video';
import { filesApi, getApiClient, getPreviewKind, isVideoFile, mediaApi } from '@forge/sdk';
import type { FileRecord } from '@forge/sdk';
import { PdfPreview } from './PdfPreview.tsx';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';

/** Inline preview for a file when previewable; renders nothing otherwise. */
export function FilePreview({ file }: { file: FileRecord }) {
  if (isVideoFile(file)) return <VideoPreview fileId={file.id} />;
  const kind = getPreviewKind(file);
  if (kind === 'image') return <ImagePreview fileId={file.id} />;
  if (kind === 'text') return <TextPreview fileId={file.id} />;
  if (kind === 'pdf') return <PdfPreview fileId={file.id} />;
  return null;
}

function VideoPreview({ fileId }: { fileId: number }) {
  const styles = useStyles();
  const [error, setError] = useState(false);
  const player = useVideoPlayer({ uri: mediaApi.streamUrl(fileId) }, (p) => {
    p.loop = false;
  });

  useEffect(() => {
    const sub = player.addListener('statusChange', ({ status }) => {
      if (status === 'error') setError(true);
    });
    return () => { sub.remove(); };
  }, [player]);

  if (error) return <Text style={styles.muted}>Couldn’t load video — use Download below.</Text>;
  return (
    <View style={styles.videoWrap}>
      <VideoView
        player={player}
        style={styles.video}
        contentFit="contain"
        nativeControls
        allowsFullscreen
        allowsPictureInPicture
      />
    </View>
  );
}

function ImagePreview({ fileId }: { fileId: number }) {
  const styles = useStyles();
  const [error, setError] = useState(false);
  if (error) return <Text style={styles.muted}>Couldn’t load preview. Use Download or Share below.</Text>;
  return (
    <View style={styles.imageWrap}>
      <Image
        source={{ uri: filesApi.viewUrl(fileId) }}
        style={styles.image}
        contentFit="contain"
        cachePolicy="memory-disk"
        transition={150}
        onError={() => setError(true)}
      />
    </View>
  );
}

function TextPreview({ fileId }: { fileId: number }) {
  const t = useTheme();
  const styles = useStyles();
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let cancelled = false;
    getApiClient()
      .getText(filesApi.downloadUrl(fileId))
      .then((t) => { if (!cancelled) setText(t); })
      .catch(() => { if (!cancelled) setError(true); });
    return () => { cancelled = true; };
  }, [fileId]);

  if (error) return <Text style={styles.muted}>Couldn’t load preview.</Text>;
  if (text === null) return <ActivityIndicator style={styles.loading} color={t.accent} />;
  return (
    <ScrollView style={styles.textWrap} nestedScrollEnabled>
      <Text style={styles.text}>{text}</Text>
    </ScrollView>
  );
}

const useStyles = makeStyles((t) => ({
  imageWrap: {
    width: '100%', aspectRatio: 1, backgroundColor: '#000',
    borderRadius: t.radMd, marginBottom: t.spaceLg, overflow: 'hidden',
  },
  image: { width: '100%', height: '100%' },
  videoWrap: {
    width: '100%', aspectRatio: 16 / 9, backgroundColor: '#000',
    borderRadius: t.radMd, marginBottom: t.spaceLg, overflow: 'hidden',
  },
  video: { width: '100%', height: '100%' },
  textWrap: {
    maxHeight: 320,
    backgroundColor: t.surfaceSecondary,
    borderRadius: t.radMd,
    padding: t.spaceMd,
    marginBottom: t.spaceLg,
  },
  text: { color: t.textSecondary, fontSize: 13, fontFamily: 'monospace' },
  muted: { color: t.textMuted, fontSize: 13, marginBottom: 16 },
  loading: { marginVertical: 24 },
}));
