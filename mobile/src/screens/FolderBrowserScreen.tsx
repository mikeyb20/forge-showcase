import { useCallback, useLayoutEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { coverKey, errorMessage, filesApi, type FileRecord, type Folder, type SharedFolder } from '@forge/sdk';
import { FileRow } from '../components/FileRow.tsx';
import { FolderRow } from '../components/FolderRow.tsx';
import { UploadSheet } from '../components/UploadSheet.tsx';
import { useFolderContents } from '../hooks/useFolderContents.ts';
import { useFileUploadQueue } from '../hooks/useFileUploadQueue.ts';
import type { FolderBrowserScreenProps } from '../navigation/types.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import { HeaderIconButton } from '../components/ui/HeaderIconButton.tsx';
import { NamePromptModal } from '../components/ui/NamePromptModal.tsx';
import { padForClip } from '../state/textPad.ts';
import { EmptyState as EmptyStateUI } from '../components/ui/EmptyState.tsx';
import { Button } from '../components/ui/Button.tsx';
import { useCoverShades } from '@forge/sdk-react';

type Row =
  | { type: 'folder'; key: string; folder: Folder }
  | { type: 'sharedFolder'; key: string; folder: SharedFolder }
  | { type: 'file'; key: string; file: FileRecord };

export function FolderBrowserScreen({ route, navigation }: FolderBrowserScreenProps) {
  const t = useTheme();
  const styles = useStyles();
  const { folderId, folderName } = route.params;
  const { folders, sharedFolders, files, loading, error, refreshing, refresh, loadMore } =
    useFolderContents(folderId);
  const [sheetOpen, setSheetOpen] = useState(false);
  const queue = useFileUploadQueue({ onUploaded: refresh });

  // Fix list 78: make a folder here (or at the top level), like the web's New folder.
  const [newFolder, setNewFolder] = useState<{ name: string; busy: boolean; error: string | null } | null>(
    null,
  );
  const createFolder = useCallback(async () => {
    if (!newFolder) return;
    const name = newFolder.name.trim();
    if (!name) return;
    setNewFolder({ ...newFolder, busy: true, error: null });
    try {
      await filesApi.createFolder(name, folderId ?? undefined);
      setNewFolder(null);
      refresh();
    } catch (e) {
      setNewFolder({ name, busy: false, error: errorMessage(e, 'Could not make the folder.') });
    }
  }, [newFolder, folderId, refresh]);

  const openPicker = useCallback(async () => {
    await queue.pickAndEnqueue(folderId);
    setSheetOpen(true);
  }, [queue, folderId]);

  useLayoutEffect(() => {
    navigation.setOptions({
      title: folderName ?? 'Files',
      headerRight: () => (
        <View style={styles.headerActions}>
          <HeaderIconButton
            icon="folder-open-outline"
            accessibilityLabel="New folder"
            onPress={() => setNewFolder({ name: '', busy: false, error: null })}
          />
          <HeaderIconButton
            icon="add"
            accessibilityLabel="Upload file"
            onPress={() => {
              void openPicker();
            }}
          />
        </View>
      ),
    });
  }, [navigation, folderName, openPicker, styles]);

  const data: Row[] = [
    ...folders.map<Row>((f) => ({ type: 'folder', key: `f_${f.id}`, folder: f })),
    ...sharedFolders.map<Row>((f) => ({ type: 'sharedFolder', key: `sf_${f.id}`, folder: f })),
    ...files.map<Row>((f) => ({ type: 'file', key: `fi_${f.id}`, file: f })),
  ];
  const isEmpty = data.length === 0;
  const folderCovers = useCoverShades(
    'folder',
    [...folders, ...sharedFolders].map((f) => coverKey(f)),
  );

  return (
    <View style={styles.container}>
      {loading && !refreshing && isEmpty ? (
        <ActivityIndicator color={t.accent} style={styles.loading} />
      ) : error && isEmpty ? (
        <View style={styles.errorWrap}>
          <EmptyStateUI
            title="Couldn't load this folder"
            description={error}
            action={<Button label="Retry" onPress={refresh} />}
          />
        </View>
      ) : (
        <FlatList
          data={data}
          keyExtractor={(item) => item.key}
          renderItem={({ item }) => (
            <RowRenderer row={item} shades={folderCovers.shades} navigation={navigation} />
          )}
          ItemSeparatorComponent={() => <View style={styles.sep} />}
          refreshing={refreshing}
          onRefresh={refresh}
          onEndReached={loadMore}
          onEndReachedThreshold={0.4}
          ListFooterComponent={
            loading && !isEmpty ? (
              <ActivityIndicator color={t.accent} style={styles.footer} />
            ) : null
          }
          ListEmptyComponent={
            <EmptyState loading={loading} folderId={folderId} onUpload={openPicker} />
          }
          contentContainerStyle={isEmpty ? styles.emptyContent : undefined}
        />
      )}
      <NamePromptModal
        title="New folder"
        visible={newFolder !== null}
        name={newFolder?.name ?? ''}
        busy={newFolder?.busy ?? false}
        error={newFolder?.error}
        onChangeName={(name) => setNewFolder((prev) => (prev ? { ...prev, name, error: null } : prev))}
        onSubmit={() => void createFolder()}
        onClose={() => setNewFolder(null)}
      />
      <UploadSheet
        visible={sheetOpen}
        onClose={() => setSheetOpen(false)}
        queue={queue}
      />
    </View>
  );
}

function RowRenderer({
  row,
  shades,
  navigation,
}: {
  row: Row;
  shades: Record<string, number>;
  navigation: FolderBrowserScreenProps['navigation'];
}) {
  if (row.type === 'folder' || row.type === 'sharedFolder') {
    return (
      <FolderRow
        folder={row.folder}
        shade={shades[coverKey(row.folder)]}
        isShared={row.type === 'sharedFolder'}
        onPress={(f) =>
          navigation.push('FolderBrowser', { folderId: f.id, folderName: f.name })
        }
      />
    );
  }
  return (
    <FileRow
      file={row.file}
      onPress={(f) => navigation.push('FileDetail', { fileId: f.id })}
    />
  );
}

function EmptyState({
  loading,
  folderId,
  onUpload,
}: {
  loading: boolean;
  folderId: number | null;
  onUpload: () => void;
}) {
  const t = useTheme();
  const styles = useStyles();
  if (loading) return null;
  if (folderId === null) {
    return (
      <EmptyStateUI
        title="No files yet"
        description="Upload your first file to get started."
        action={<Button label="Upload" onPress={onUpload} />}
      />
    );
  }
  return <EmptyStateUI title="This folder is empty" />;
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: t.spaceSm },
  loading: { marginTop: 32 },
  errorWrap: { flex: 1, justifyContent: 'center' },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: t.surfaceTertiary },
  footer: { paddingVertical: 12 },
  empty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: t.spaceXl,
    paddingVertical: 48,
  },
  emptyContent: { flexGrow: 1 },
  emptyTitle: { color: t.textMuted, fontSize: 16, textAlign: 'center', marginBottom: 16 },
  uploadBtn: {
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceMd,
    borderRadius: t.radMd,
    backgroundColor: t.accent,
  },
  uploadTxt: { color: t.onAccent, fontSize: 15, fontWeight: '500' },
  addBtn: { paddingHorizontal: 8 },
  addTxt: { color: t.textPrimary, fontSize: 28, fontWeight: '300', lineHeight: 30 },
}));
