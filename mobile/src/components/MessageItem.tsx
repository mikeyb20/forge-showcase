import { useState } from 'react';
import {
  Alert,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { chatTimeLabel, type Message } from '@forge/sdk';
import { makeStyles } from '../theme/makeStyles.ts';
import { OVERLAY_SCRIM } from '../theme/constants.ts';
import { MessageAttachmentView } from './MessageAttachmentView.tsx';
import { navigateToTarget } from '../navigation/navigationRef.ts';
import { clipPadRight, padForClip } from '../state/textPad.ts';
import { DEVICE_TIME_ZONE } from '../state/threadRows.ts';

export interface MessageItemProps {
  message: Message;
  isOwn: boolean;
  onEditSubmit: (id: number, text: string) => Promise<void>;
  onDelete: (id: number) => Promise<void>;
}

export function MessageItem({ message, isOwn, onEditSubmit, onDelete }: MessageItemProps) {
  const styles = useStyles();
  const [menuOpen, setMenuOpen] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editText, setEditText] = useState('');
  // AC-76: the exact time shows only after a tap on the bubble.
  const [showTime, setShowTime] = useState(false);

  function openMenu() {
    if (!message.isPending) setMenuOpen(true);
  }

  function startEdit() {
    setMenuOpen(false);
    setEditText(message.content);
    setIsEditing(true);
  }

  return (
    <View style={[styles.row, isOwn ? styles.rowOwn : styles.rowOther]}>
      <Pressable
        onPress={() => setShowTime((v) => !v)}
        onLongPress={openMenu}
        delayLongPress={350}
        disabled={isEditing}
        style={[
          styles.bubble,
          isOwn ? styles.bubbleOwn : styles.bubbleOther,
          message.isPending && styles.pending,
        ]}
      >
        {isEditing ? (
          <MessageEditField
            initial={message.content}
            value={editText}
            onChange={setEditText}
            onCancel={() => setIsEditing(false)}
            onSave={async (v) => {
              await onEditSubmit(message.id, v);
              setIsEditing(false);
            }}
          />
        ) : (
          <View>
            {message.content ? (
              <Text
                style={[
                  styles.body,
                  isOwn && styles.bodyOwn,
                  { paddingRight: clipPadRight(message.content) },
                ]}
              >
                {message.content}
              </Text>
            ) : null}
            {message.attachment && (
              <MessageAttachmentView
                attachment={message.attachment}
                ownerId={message.senderId}
                createdAt={message.createdAt}
                onOpen={(fileId) =>
                  navigateToTarget({ stack: 'Files', screen: 'FileDetail', params: { fileId } })
                }
              />
            )}
            {message.editedAt && (
              <Text style={[styles.edited, isOwn && styles.editedOwn]}> (edited)</Text>
            )}
          </View>
        )}
      </Pressable>
      {showTime && !isEditing && (
        <Text style={styles.time}>{chatTimeLabel(new Date(message.createdAt), DEVICE_TIME_ZONE)}</Text>
      )}

      <MessageActionSheet
        visible={menuOpen}
        showOwnActions={isOwn}
        onClose={() => setMenuOpen(false)}
        onEdit={startEdit}
        onDelete={() => onDelete(message.id)}
        onCopy={() => void Clipboard.setStringAsync(message.content)}
      />
    </View>
  );
}

interface MessageEditFieldProps {
  initial: string;
  value: string;
  onChange: (v: string) => void;
  onCancel: () => void;
  onSave: (trimmed: string) => Promise<void>;
}

function MessageEditField({ initial, value, onChange, onCancel, onSave }: MessageEditFieldProps) {
  const styles = useStyles();
  const [busy, setBusy] = useState(false);
  const trimmed = value.trim();
  const canSave = !busy && trimmed.length > 0 && trimmed !== initial;

  async function save() {
    if (!canSave) return onCancel();
    setBusy(true);
    try {
      await onSave(trimmed);
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Failed to save edit';
      Alert.alert('Edit failed', msg);
    } finally {
      setBusy(false);
    }
  }

  return (
    <View>
      <TextInput
        value={value}
        onChangeText={onChange}
        multiline
        autoFocus
        style={styles.editInput}
        editable={!busy}
      />
      <View style={styles.editRow}>
        <Pressable onPress={onCancel} disabled={busy} style={styles.editBtn}>
          <Text style={styles.editBtnTxt}>{padForClip('Cancel')}</Text>
        </Pressable>
        <Pressable onPress={save} disabled={!canSave} style={styles.editBtn}>
          <Text style={[styles.editBtnTxt, styles.editBtnSave]}>
            {padForClip(busy ? 'Saving…' : 'Save')}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

interface MessageActionSheetProps {
  visible: boolean;
  showOwnActions: boolean;
  onClose: () => void;
  onEdit: () => void;
  onDelete: () => Promise<void>;
  onCopy: () => void;
}

function MessageActionSheet({
  visible,
  showOwnActions,
  onClose,
  onEdit,
  onDelete,
  onCopy,
}: MessageActionSheetProps) {
  const styles = useStyles();
  // Keep the Cancel row above the Android system-nav zone (Modal ignores SafeAreaView).
  const insets = useSafeAreaInsets();
  function confirmDelete() {
    onClose();
    Alert.alert('Delete message?', 'This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          onDelete().catch((e: unknown) => {
            const msg = e instanceof Error ? e.message : 'Failed to delete';
            Alert.alert('Delete failed', msg);
          });
        },
      },
    ]);
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable
          style={[styles.sheet, { paddingBottom: 8 + insets.bottom }]}
          onPress={() => undefined}
        >
          {showOwnActions && (
            <Pressable onPress={onEdit} style={styles.sheetItem}>
              <Text style={styles.sheetTxt}>Edit</Text>
            </Pressable>
          )}
          {showOwnActions && (
            <Pressable onPress={confirmDelete} style={styles.sheetItem}>
              <Text style={[styles.sheetTxt, styles.destructive]}>Delete</Text>
            </Pressable>
          )}
          <Pressable
            onPress={() => {
              onClose();
              onCopy();
            }}
            style={styles.sheetItem}
          >
            <Text style={styles.sheetTxt}>Copy</Text>
          </Pressable>
          <Pressable onPress={onClose} style={[styles.sheetItem, styles.sheetCancel]}>
            <Text style={[styles.sheetTxt, styles.cancelTxt]}>Cancel</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const useStyles = makeStyles((t) => ({
  // Rows sit inside a MessageGroup, which owns the side padding and the avatar column.
  row: { paddingVertical: 2 },
  rowOwn: { alignItems: 'flex-end' },
  rowOther: { alignItems: 'flex-start' },
  time: { color: t.textMuted, fontSize: 11, marginTop: 2, paddingHorizontal: 4 },
  bubble: {
    maxWidth: '85%',
    paddingHorizontal: t.spaceMd,
    paddingVertical: t.spaceSm,
    borderRadius: t.radXl,
  },
  bubbleOwn: { backgroundColor: t.accent },
  bubbleOther: { backgroundColor: t.surfaceTertiary },
  pending: { opacity: 0.6 },
  // No explicit lineHeight — letting RN compute from font metrics fixes an
  // Android NA / Fabric clip where lineHeight < natural height crops the
  // trailing glyph at the right bearing.
  body: { color: t.textPrimary, fontSize: 15 },
  bodyOwn: { color: t.onAccent },
  edited: { color: t.textMuted, fontSize: 11, fontStyle: 'italic' },
  editedOwn: { color: t.onAccent, opacity: 0.75 },

  editInput: {
    minWidth: 180,
    color: t.textPrimary,
    fontSize: 15,
    backgroundColor: OVERLAY_SCRIM,
    borderRadius: t.radMd,
    padding: t.spaceSm,
  },
  editRow: { flexDirection: 'row', justifyContent: 'flex-end', marginTop: 6 },
  editBtn: { paddingHorizontal: t.spaceMd, paddingVertical: 4 },
  editBtnTxt: { color: t.textSecondary, fontSize: 13 },
  editBtnSave: { color: t.textPrimary, fontWeight: '600' },

  // scrim — no SDK overlay token yet (chunk 60)
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: OVERLAY_SCRIM },
  sheet: {
    backgroundColor: t.surfaceElevated,
    paddingVertical: t.spaceSm,
    borderTopLeftRadius: t.radLg,
    borderTopRightRadius: t.radLg,
  },
  sheetItem: { paddingVertical: t.spaceLg, paddingHorizontal: 20 },
  sheetCancel: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.borderDefault },
  sheetTxt: { color: t.textPrimary, fontSize: 16 },
  destructive: { color: t.error },
  cancelTxt: { color: t.textSecondary },
}));
