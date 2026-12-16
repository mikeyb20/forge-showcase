import { useCallback, useMemo, useState } from 'react';
import { Alert, ScrollView, Text, View, type TextStyle } from 'react-native';
import { UploadSheet } from '../components/UploadSheet.tsx';
import { Button } from '../components/ui/Button.tsx';
import { Card } from '../components/ui/Card.tsx';
import { useFileUploadQueue } from '../hooks/useFileUploadQueue.ts';
import { usePhotosFolder } from '../hooks/usePhotosFolder.ts';
import { allImages } from '../state/shareTarget.ts';
import { setPendingChatShare } from '../state/pendingChatShare.ts';
import { formatBytes } from '@forge/sdk';
import { makeStyles } from '../theme/makeStyles.ts';
import type { ShareTargetScreenProps } from '../navigation/types.ts';

export function ShareTargetScreen({ route, navigation }: ShareTargetScreenProps) {
  const styles = useStyles();
  const { inputs } = route.params;
  const queue = useFileUploadQueue({ onUploaded: () => {} });
  const { ensure, loading } = usePhotosFolder();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const onlyImages = useMemo(() => allImages(inputs), [inputs]);
  const single = inputs.length === 1;
  const summary = useMemo(() => {
    if (inputs.length === 0) return 'Nothing shared';
    if (single) return `${inputs[0].name} · ${formatBytes(inputs[0].size)}`;
    return `${inputs.length} files`;
  }, [inputs, single]);

  const saveToFiles = useCallback(async () => {
    setBusy(true);
    try {
      await queue.enqueue(inputs, null); // null → user's root Files
      setSheetOpen(true);
    } catch (e) {
      Alert.alert('Upload failed', e instanceof Error ? e.message : 'Could not start the upload');
    } finally {
      setBusy(false);
    }
  }, [inputs, queue]);

  const addToPhotos = useCallback(async () => {
    setBusy(true);
    try {
      const folderId = await ensure();
      await queue.enqueue(inputs, folderId);
      setSheetOpen(true);
    } catch (e) {
      Alert.alert('Upload failed', e instanceof Error ? e.message : 'Could not start the upload');
    } finally {
      setBusy(false);
    }
  }, [inputs, ensure, queue]);

  const attachInChat = useCallback(() => {
    const file = inputs[0];
    if (!file) return;
    setPendingChatShare(file);
    navigation.replace('Tabs', {
      screen: 'Chat',
      params: { screen: 'ChannelList', params: { mode: 'sharePick' } },
    });
  }, [inputs, navigation]);

  return (
    <View style={styles.container}>
      <ScrollView contentContainerStyle={styles.content}>
        <Card style={styles.card}>
          <Text style={styles.title}>Share to Forge</Text>
          <Text style={styles.subtitle} numberOfLines={2}>
            {summary}
          </Text>
          <Button
            label="Save to Files"
            onPress={() => void saveToFiles()}
            loading={busy}
            disabled={inputs.length === 0}
            fullWidth
          />
          <View style={styles.gap} />
          <Button
            variant="secondary"
            label="Add to Photos"
            onPress={() => void addToPhotos()}
            loading={busy}
            disabled={!onlyImages || loading}
            fullWidth
          />
          <View style={styles.gap} />
          <Button
            variant="secondary"
            label="Attach in chat"
            onPress={attachInChat}
            disabled={!single || busy}
            fullWidth
          />
          <View style={styles.gap} />
          <Button
            variant="danger"
            label="Cancel"
            onPress={() => navigation.goBack()}
            disabled={busy}
            fullWidth
          />
        </Card>
      </ScrollView>
      <UploadSheet
        visible={sheetOpen}
        onClose={() => {
          setSheetOpen(false);
          navigation.goBack();
        }}
        queue={queue}
      />
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  content: { padding: 16 },
  card: { padding: 16 },
  title: {
    color: t.textPrimary,
    fontSize: t.fontSizeLg,
    fontWeight: t.fontWeightSemibold as TextStyle['fontWeight'],
    marginBottom: t.spaceXs,
  },
  subtitle: { color: t.textSecondary, fontSize: t.fontSizeSm, marginBottom: 16 },
  gap: { height: 12 },
}));
