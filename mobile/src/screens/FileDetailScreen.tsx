import { useLayoutEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { filesApi, getApiClient, isAudioFile, formatBytes } from '@forge/sdk';
import { useAuth, usePlayer } from '@forge/sdk-react';
import { Button } from '../components/ui/Button.tsx';
import { FilePreview } from '../components/FilePreview.tsx';
import { useFileMeta } from '../hooks/useFileMeta.ts';
import { isFileOwner } from '../state/fileOwnership.ts';
import type { FileDetailScreenProps } from '../navigation/types.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';

export function FileDetailScreen({ route, navigation }: FileDetailScreenProps) {
  const t = useTheme();
  const styles = useStyles();
  const { fileId } = route.params;
  const { user } = useAuth();
  const { file, loading, error } = useFileMeta(fileId);
  const { playFiles } = usePlayer();
  const [downloading, setDownloading] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [starting, setStarting] = useState(false);

  useLayoutEffect(() => {
    navigation.setOptions({ title: file?.filename ?? 'File' });
  }, [navigation, file?.filename]);

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={t.accent} />
      </View>
    );
  }
  if (error || !file) {
    return (
      <View style={styles.center}>
        <Text style={styles.errorTxt}>{error ?? 'File not found'}</Text>
      </View>
    );
  }

  async function handlePlay() {
    if (!isAudioFile(file!)) return;
    setStarting(true);
    try {
      await playFiles([file!], 0);
    } catch (e: unknown) {
      Alert.alert('Playback failed', e instanceof Error ? e.message : 'Unknown error');
    } finally {
      setStarting(false);
    }
  }

  async function handleDownload() {
    setDownloading(true);
    try {
      const { blob } = await getApiClient().getBlob(filesApi.downloadUrl(fileId), {
        fileName: file!.filename,
        disposition: 'save',
      });
      // blob is the saved location; null means the user cancelled the folder picker.
      if (blob) {
        Alert.alert('Saved', `"${file!.filename}" was saved to your download folder.`);
      }
    } catch (e: unknown) {
      Alert.alert('Download failed', e instanceof Error ? e.message : 'Unknown error');
    } finally {
      setDownloading(false);
    }
  }

  async function handleShare() {
    setSharing(true);
    try {
      await getApiClient().getBlob(filesApi.downloadUrl(fileId), {
        fileName: file!.filename,
        disposition: 'share',
      });
    } catch (e: unknown) {
      Alert.alert('Share failed', e instanceof Error ? e.message : 'Unknown error');
    } finally {
      setSharing(false);
    }
  }

  async function confirmDelete() {
    setDeleting(true);
    try {
      await filesApi.remove(fileId);
      navigation.goBack();
    } catch (e: unknown) {
      Alert.alert('Delete failed', e instanceof Error ? e.message : 'Unknown error');
      setDeleting(false);
    }
  }

  function askDelete() {
    Alert.alert(
      'Delete file?',
      `"${file!.filename}" will be permanently removed.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: confirmDelete },
      ],
    );
  }

  const owned = isFileOwner(file, user?.id);

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <FilePreview file={file} />
      <MetadataRow label="Name" value={file.filename} />
      <MetadataRow label="Size" value={formatBytes(file.size_bytes)} />
      <MetadataRow label="Type" value={file.mime_type ?? 'unknown'} />
      <MetadataRow label="Created" value={new Date(file.created_at).toLocaleString()} />
      <MetadataRow label="Owner" value={owned ? 'You' : `User ${file.owner_id}`} />
      <View style={styles.actions}>
        {isAudioFile(file) && (
          <Button variant="primary" label="Play" loading={starting} onPress={handlePlay} />
        )}
        <Button
          variant={isAudioFile(file) ? 'secondary' : 'primary'}
          label="Download"
          loading={downloading}
          onPress={handleDownload}
        />
        <Button variant="secondary" label="Share" loading={sharing} onPress={handleShare} />
        {owned && (
          <Button variant="danger" label="Delete" loading={deleting} onPress={askDelete} />
        )}
      </View>
    </ScrollView>
  );
}

function MetadataRow({ label, value }: { label: string; value: string }) {
  const t = useTheme();
  const styles = useStyles();
  return (
    <View style={styles.metaRow}>
      <Text style={styles.metaLabel}>{label}</Text>
      <Text style={styles.metaValue} numberOfLines={3}>
        {value}
      </Text>
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  actions: { marginTop: t.spaceXl, gap: 12 },
  content: { padding: 16 },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: t.surfacePrimary,
  },
  errorTxt: { color: t.error, fontSize: 14, paddingHorizontal: t.spaceXl, textAlign: 'center' },
  metaRow: {
    paddingVertical: t.spaceMd,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: t.borderSubtle,
  },
  metaLabel: { color: t.textMuted, fontSize: 12, marginBottom: t.spaceXs, textTransform: 'uppercase' },
  metaValue: { color: t.textPrimary, fontSize: 16 },
}));
