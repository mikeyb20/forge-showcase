import { useCallback, useState } from 'react';
import { Alert, Linking, ScrollView, Text, View, type TextStyle } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { UploadSheet } from '../components/UploadSheet.tsx';
import { Button } from '../components/ui/Button.tsx';
import { Card } from '../components/ui/Card.tsx';
import { EmptyState } from '../components/ui/EmptyState.tsx';
import { useFileUploadQueue } from '../hooks/useFileUploadQueue.ts';
import { usePhotosFolder } from '../hooks/usePhotosFolder.ts';
import { imageAssetsToUploadInputs, type PickedImageAsset } from '../state/photoAsset.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import type { PhotosHomeScreenProps } from '../navigation/types.ts';

export function PhotosHomeScreen(_props: PhotosHomeScreenProps) {
  const styles = useStyles();
  const { ensure, loading } = usePhotosFolder();
  const queue = useFileUploadQueue({ onUploaded: () => {} });
  const [sheetOpen, setSheetOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const handleAssets = useCallback(
    async (assets: PickedImageAsset[]) => {
      if (assets.length === 0) return;
      setBusy(true);
      try {
        const folderId = await ensure();
        await queue.enqueue(imageAssetsToUploadInputs(assets), folderId);
        setSheetOpen(true);
      } catch (e) {
        Alert.alert('Upload failed', e instanceof Error ? e.message : 'Could not start the upload');
      } finally {
        setBusy(false);
      }
    },
    [ensure, queue],
  );

  const onTakePhoto = useCallback(async () => {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) {
      promptSettings(perm.canAskAgain, 'Camera');
      return;
    }
    const res = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.9 });
    if (res.canceled) return;
    await handleAssets(res.assets);
  }, [handleAssets]);

  const onChoose = useCallback(async () => {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      promptSettings(perm.canAskAgain, 'Photo library');
      return;
    }
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      quality: 0.9,
    });
    if (res.canceled) return;
    await handleAssets(res.assets);
  }, [handleAssets]);

  return (
    <View style={styles.container}>
      <ScrollView contentContainerStyle={styles.content}>
        <Card style={styles.card}>
          <Text style={styles.title}>Add photos</Text>
          <Text style={styles.subtitle}>Capture or upload to your Forge Photos library.</Text>
          <Button
            label="Take Photo"
            onPress={() => {
              void onTakePhoto();
            }}
            loading={busy}
            disabled={loading}
            fullWidth
          />
          <View style={styles.gap} />
          <Button
            variant="secondary"
            label="Choose from Library"
            onPress={() => {
              void onChoose();
            }}
            loading={busy}
            disabled={loading}
            fullWidth
          />
        </Card>
        <EmptyState
          title="Photos land in your gallery"
          description="Photos you capture or upload appear in the Photos tab, grouped by date."
        />
      </ScrollView>
      <UploadSheet visible={sheetOpen} onClose={() => setSheetOpen(false)} queue={queue} />
    </View>
  );
}

function promptSettings(canAskAgain: boolean, what: string) {
  if (canAskAgain) return; // system will re-prompt next attempt
  Alert.alert(
    `${what} permission required`,
    `Open Settings to grant ${what.toLowerCase()} access.`,
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Open Settings', onPress: () => void Linking.openSettings() },
    ],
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
