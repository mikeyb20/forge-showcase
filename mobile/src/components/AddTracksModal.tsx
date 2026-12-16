import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { filesApi, isAudioFile, playlistsApi, type FileRecord } from '@forge/sdk';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import { OVERLAY_SCRIM } from '../theme/constants.ts';

export interface AddTracksModalProps {
  visible: boolean;
  playlistId: number;
  /** file_ids already in the playlist — shown as "Added" and not addable. */
  existingFileIds: Set<number>;
  onClose: () => void;
  /** Called on close if at least one track was added, so the playlist refetches. */
  onAdded: () => void;
}

// How many pages of files (100 each) to sweep for audio. Personal libraries are
// small; full pagination of the picker is deferred.
const MAX_PAGES = 3;
const PAGE_SIZE = 100;

export function AddTracksModal({
  visible,
  playlistId,
  existingFileIds,
  onClose,
  onAdded,
}: AddTracksModalProps) {
  const t = useTheme();
  const styles = useStyles();
  const [files, setFiles] = useState<FileRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [addedIds, setAddedIds] = useState<Set<number>>(new Set());
  const [addingId, setAddingId] = useState<number | null>(null);

  const fetchAudio = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const acc: FileRecord[] = [];
      let cursor: { cursor_created_at: string; cursor_id: number } | undefined = undefined;
      for (let i = 0; i < MAX_PAGES; i++) {
        const res = await filesApi.list(cursor, PAGE_SIZE, -1);
        acc.push(...res.files.filter(isAudioFile));
        if (!res.has_more || !res.next_cursor) break;
        cursor = { cursor_created_at: res.next_cursor.created_at, cursor_id: res.next_cursor.id };
      }
      setFiles(acc);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to load files');
    } finally {
      setLoading(false);
    }
  }, []);

  // Fetch once per open; reset transient state when the sheet closes.
  useEffect(() => {
    if (visible) {
      void fetchAudio();
    } else {
      setQuery('');
      setAddedIds(new Set());
    }
  }, [visible, fetchAudio]);

  const handleClose = () => {
    if (addedIds.size > 0) onAdded();
    onClose();
  };

  const add = async (fileId: number) => {
    setAddingId(fileId);
    try {
      await playlistsApi.addTrack(playlistId, fileId);
      setAddedIds((prev) => new Set(prev).add(fileId));
    } catch (e: unknown) {
      Alert.alert('Add failed', e instanceof Error ? e.message : 'Unknown error');
    } finally {
      setAddingId(null);
    }
  };

  const q = query.trim().toLowerCase();
  const filtered = q ? files.filter((f) => f.filename.toLowerCase().includes(q)) : files;

  // Keep the list above the Android system-nav zone (Modal ignores SafeAreaView).
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={handleClose}>
      <View style={styles.backdrop}>
        <View style={[styles.sheet, { paddingBottom: insets.bottom }]}>
          <View style={styles.header}>
            <Text style={styles.title}>Add tracks</Text>
            <Pressable onPress={handleClose} hitSlop={12} style={styles.doneBtn}>
              <Text style={styles.doneTxt}>Done</Text>
            </Pressable>
          </View>
          <TextInput
            style={styles.search}
            placeholder="Search audio files"
            placeholderTextColor={t.textMuted}
            value={query}
            onChangeText={setQuery}
            autoCorrect={false}
            autoCapitalize="none"
          />
          {loading ? (
            <View style={styles.center}>
              <ActivityIndicator color={t.accent} />
            </View>
          ) : error ? (
            <View style={styles.center}>
              <Text style={styles.errorTxt}>{error}</Text>
              <Pressable onPress={() => void fetchAudio()} style={styles.retryBtn}>
                <Text style={styles.retryTxt}>Retry</Text>
              </Pressable>
            </View>
          ) : (
            <FlatList
              data={filtered}
              keyExtractor={(f) => String(f.id)}
              keyboardShouldPersistTaps="handled"
              ItemSeparatorComponent={() => <View style={styles.sep} />}
              ListEmptyComponent={
                <View style={styles.center}>
                  <Text style={styles.emptyTxt}>
                    {files.length === 0 ? 'No audio files found' : 'No matches'}
                  </Text>
                </View>
              }
              renderItem={({ item }) => {
                const already = existingFileIds.has(item.id) || addedIds.has(item.id);
                return (
                  <View style={styles.row}>
                    <Text style={styles.rowName} numberOfLines={1}>
                      {item.filename}
                    </Text>
                    {already ? (
                      <Text style={styles.added}>Added</Text>
                    ) : addingId === item.id ? (
                      <ActivityIndicator color={t.accent} />
                    ) : (
                      <Pressable
                        onPress={() => void add(item.id)}
                        hitSlop={8}
                        style={styles.addBtn}
                      >
                        <Text style={styles.addTxt}>Add</Text>
                      </Pressable>
                    )}
                  </View>
                );
              }}
            />
          )}
        </View>
      </View>
    </Modal>
  );
}

const useStyles = makeStyles((t) => ({
  backdrop: { flex: 1, backgroundColor: OVERLAY_SCRIM, justifyContent: 'flex-end' },
  sheet: {
    height: '80%',
    backgroundColor: t.surfacePrimary,
    borderTopLeftRadius: t.radLg,
    borderTopRightRadius: t.radLg,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceLg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: t.borderDefault,
  },
  title: { color: t.textPrimary, fontSize: 17, fontWeight: '600' },
  doneBtn: { padding: 4 },
  doneTxt: { color: t.accent, fontSize: 15 },
  search: {
    backgroundColor: t.surfaceTertiary,
    color: t.textPrimary,
    marginHorizontal: t.spaceLg,
    marginVertical: t.spaceMd,
    paddingHorizontal: t.spaceMd,
    paddingVertical: t.spaceMd,
    borderRadius: t.radMd,
    fontSize: 15,
  },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: t.space2xl, gap: 12 },
  errorTxt: { color: t.error, fontSize: 14, textAlign: 'center' },
  emptyTxt: { color: t.textMuted, fontSize: 15 },
  retryBtn: {
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceSm,
    backgroundColor: t.surfaceTertiary,
    borderRadius: t.radSm,
  },
  retryTxt: { color: t.textPrimary },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: t.surfaceTertiary },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceLg,
  },
  rowName: { color: t.textPrimary, fontSize: 15, flex: 1, marginRight: 12 },
  added: { color: t.textMuted, fontSize: 14 },
  addBtn: {
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceSm,
    backgroundColor: t.accent,
    borderRadius: t.radMd,
  },
  addTxt: { color: t.onAccent, fontSize: 14, fontWeight: '600' },
}));
