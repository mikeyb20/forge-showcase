import { useState } from 'react';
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
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { errorMessage, type AssistantConversation } from '@forge/sdk';
import { conversationTitle, type ConversationsState } from '@forge/sdk-react';
import { formatRelativeDate } from '../../state/relativeDate.ts';
import { padForClip } from '../../state/textPad.ts';
import { makeStyles } from '../../theme/makeStyles.ts';
import { useTheme } from '../../theme/useTheme.ts';
import { Button } from '../ui/Button.tsx';
import { HeaderIconButton } from '../ui/HeaderIconButton.tsx';

interface ChatsSheetProps {
  visible: boolean;
  onClose: () => void;
  list: ConversationsState;
  activeId: number | undefined;
  search: string;
  onSearch: (text: string) => void;
  onSelect: (id: number) => void;
  /** After a delete, so the screen can move off a chat that no longer exists. */
  onDeleted: (id: number) => void;
}

/**
 * The phone's saved chats (fix list 79, the web's chat picker): search, open, rename,
 * delete and "Load more". Each row's ⋯ opens Rename / Delete.
 */
export function ChatsSheet({
  visible,
  onClose,
  list,
  activeId,
  search,
  onSearch,
  onSelect,
  onDeleted,
}: ChatsSheetProps) {
  const t = useTheme();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const [renaming, setRenaming] = useState<{ id: number; text: string } | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const saveRename = async () => {
    if (!renaming) return;
    const title = renaming.text.trim();
    if (!title) return;
    setBusyId(renaming.id);
    setError(null);
    try {
      await list.rename(renaming.id, title);
      setRenaming(null);
    } catch (e) {
      setError(errorMessage(e, 'Could not rename the chat.'));
    } finally {
      setBusyId(null);
    }
  };

  const askDelete = (c: AssistantConversation) => {
    Alert.alert('Delete chat?', `“${conversationTitle(c)}” and all its messages will be deleted.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          setBusyId(c.id);
          setError(null);
          list
            .remove(c.id)
            .then(() => onDeleted(c.id))
            .catch((e: unknown) => setError(errorMessage(e, 'Could not delete the chat.')))
            .finally(() => setBusyId(null));
        },
      },
    ]);
  };

  const rowMenu = (c: AssistantConversation) => {
    Alert.alert(conversationTitle(c), undefined, [
      { text: 'Rename', onPress: () => setRenaming({ id: c.id, text: c.title }) },
      { text: 'Delete', style: 'destructive', onPress: () => askDelete(c) },
      { text: 'Cancel', style: 'cancel' },
    ]);
  };

  const renderRow = ({ item: c }: { item: AssistantConversation }) => {
    if (renaming?.id === c.id) {
      return (
        <View style={[styles.row, styles.renameRow]}>
          <TextInput
            value={renaming.text}
            onChangeText={(text) => setRenaming({ id: c.id, text })}
            autoFocus
            maxLength={120}
            placeholder="Chat name"
            placeholderTextColor={t.textMuted}
            style={styles.input}
            returnKeyType="done"
            onSubmitEditing={() => void saveRename()}
            accessibilityLabel="Chat name"
          />
          <Button
            dense
            label="Save"
            onPress={() => void saveRename()}
            loading={busyId === c.id}
            disabled={!renaming.text.trim()}
          />
          <Button dense variant="ghost" label="Cancel" onPress={() => setRenaming(null)} />
        </View>
      );
    }
    const active = c.id === activeId;
    return (
      <View style={[styles.row, active && styles.activeRow]}>
        <Pressable
          style={styles.rowMain}
          onPress={() => onSelect(c.id)}
          onLongPress={() => rowMenu(c)}
          accessibilityRole="button"
          accessibilityState={{ selected: active }}
        >
          <Text style={[styles.title, active && styles.activeTitle]} numberOfLines={1}>
            {padForClip(conversationTitle(c))}
          </Text>
          <Text style={styles.sub} numberOfLines={1}>
            {padForClip(
              [c.preview, formatRelativeDate(c.updatedAt)].filter(Boolean).join(' · '),
            )}
          </Text>
        </Pressable>
        {busyId === c.id ? (
          <ActivityIndicator color={t.textMuted} />
        ) : (
          <HeaderIconButton
            icon="ellipsis-horizontal"
            onPress={() => rowMenu(c)}
            accessibilityLabel={`Chat options: ${conversationTitle(c)}`}
          />
        )}
      </View>
    );
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} presentationStyle="pageSheet">
      <View style={[styles.sheet, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
        <View style={styles.header}>
          <Text style={styles.heading}>{padForClip('Chats')}</Text>
          <HeaderIconButton icon="close" onPress={onClose} accessibilityLabel="Close chats" />
        </View>
        <View style={styles.searchRow}>
          <Ionicons name="search" size={18} color={t.textMuted} />
          <TextInput
            value={search}
            onChangeText={onSearch}
            placeholder="Search chats"
            placeholderTextColor={t.textMuted}
            style={styles.searchInput}
            returnKeyType="search"
            accessibilityLabel="Search chats"
          />
        </View>
        {(error ?? list.error) ? <Text style={styles.error}>{padForClip(error ?? list.error ?? '')}</Text> : null}
        <FlatList
          data={list.items}
          keyExtractor={(c) => String(c.id)}
          renderItem={renderRow}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.list}
          ListEmptyComponent={
            list.ready ? (
              <Text style={styles.empty}>{padForClip(search.trim() ? 'No chats match.' : 'No saved chats yet.')}</Text>
            ) : (
              <ActivityIndicator color={t.textMuted} style={styles.spinner} />
            )
          }
          ListFooterComponent={
            list.hasMore ? (
              <View style={styles.more}>
                <Button
                  variant="tonal"
                  label="Load more"
                  loading={list.loading}
                  onPress={() => void list.loadMore()}
                />
              </View>
            ) : null
          }
        />
      </View>
    </Modal>
  );
}

const useStyles = makeStyles((t) => ({
  sheet: { flex: 1, backgroundColor: t.surfacePrimary },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceMd,
  },
  heading: { color: t.textPrimary, fontSize: t.fontSizeLg, fontWeight: '600' },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: t.spaceSm,
    marginHorizontal: t.spaceLg,
    marginBottom: t.spaceSm,
    paddingHorizontal: t.spaceMd,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.borderDefault,
    borderRadius: t.radMd,
    backgroundColor: t.surfaceSecondary,
  },
  searchInput: { flex: 1, color: t.textPrimary, paddingVertical: t.spaceSm, fontSize: t.fontSizeMd },
  list: { paddingBottom: t.spaceLg },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: t.spaceSm,
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceSm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: t.borderDefault,
  },
  activeRow: { backgroundColor: t.surfaceTertiary },
  renameRow: { paddingVertical: t.spaceXs },
  rowMain: { flex: 1, minWidth: 0, gap: 2 },
  title: { color: t.textPrimary, fontSize: t.fontSizeMd },
  activeTitle: { fontWeight: '600' },
  sub: { color: t.textMuted, fontSize: t.fontSizeSm },
  input: {
    flex: 1,
    color: t.textPrimary,
    backgroundColor: t.surfaceSecondary,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.borderDefault,
    borderRadius: t.radMd,
    paddingHorizontal: t.spaceMd,
    paddingVertical: t.spaceSm,
    fontSize: t.fontSizeMd,
  },
  error: { color: t.error, paddingHorizontal: t.spaceLg, paddingBottom: t.spaceSm },
  empty: { color: t.textMuted, padding: t.spaceLg },
  spinner: { padding: t.spaceLg },
  more: { padding: t.spaceLg, alignItems: 'center' },
}));
