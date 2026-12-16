import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import { useChat } from '@forge/sdk-react';
import { getApiClient, formatBytes } from '@forge/sdk';
import type { FileRecord } from '@forge/sdk';
import { fileRecordToMessageAttachment } from '../state/chatAttachment.ts';
import { takePendingChatShare } from '../state/pendingChatShare.ts';
import type { UploadInput } from '../state/uploadProgress.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';

export interface ComposeInputProps {
  // Set by the share flow (chunk 79): on mount, pre-stage the file handed off in
  // pendingChatShare so the user can add a caption and send it as an attachment.
  initialShareFromHolder?: boolean;
}

export function ComposeInput({ initialShareFromHolder }: ComposeInputProps = {}) {
  const t = useTheme();
  const styles = useStyles();
  const { sendMessage, sendTyping } = useChat();
  const [text, setText] = useState('');
  // Keep the latest typed value in a ref so onPressSend can read what the
  // user actually sees, not the React state which may lag one character behind
  // on Android while the IME compose buffer is still open.
  const textRef = useRef('');
  const inputRef = useRef<TextInput>(null);

  // Staged attachment. Held in a ref too so commitSend() reads it after the
  // async blur (same reason as textRef).
  const [attachment, setAttachment] = useState<FileRecord | null>(null);
  const attachmentRef = useRef<FileRecord | null>(null);
  const [uploading, setUploading] = useState(false);

  const trimmed = text.trim();
  const canSend = (trimmed.length > 0 || attachment !== null) && !uploading;

  // Latch a pending-send across blur. The Android IME compose buffer may hold
  // the last typed characters until blur completes; we use TextInput's
  // onEndEditing (fires AFTER the IME commit) as the actual send trigger.
  const wantSendRef = useRef(false);

  function setStagedAttachment(rec: FileRecord | null) {
    setAttachment(rec);
    attachmentRef.current = rec;
  }

  function onChangeText(v: string) {
    setText(v);
    textRef.current = v;
    if (v.length > 0) sendTyping();
  }

  // Upload core shared by the file picker and the share-into-Forge entry point.
  async function uploadAndStage(file: UploadInput) {
    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('file', {
        uri: file.uri,
        name: file.name,
        type: file.mimeType ?? 'application/octet-stream',
      } as unknown as Blob);
      // No folder_id → uploads to the user's root; recipient access via chunk 76b.
      const rec = await getApiClient().uploadFileWithProgress<FileRecord>(
        '/api/v1/files/upload',
        formData,
        () => {},
      );
      setStagedAttachment(rec);
    } catch (e) {
      Alert.alert('Upload failed', e instanceof Error ? e.message : 'Unknown error');
    } finally {
      setUploading(false);
    }
  }

  async function pickAndUpload() {
    const res = await DocumentPicker.getDocumentAsync({
      multiple: false,
      copyToCacheDirectory: true,
    });
    if (res.canceled) return;
    const a = res.assets[0];
    if (!a) return;
    await uploadAndStage({ uri: a.uri, name: a.name, size: a.size ?? 0, mimeType: a.mimeType });
  }

  // Share flow: consume the one-shot pending file (set by ShareTargetScreen) and
  // stage it for sending. Runs once on mount when the screen was opened via share.
  useEffect(() => {
    if (!initialShareFromHolder) return;
    const f = takePendingChatShare();
    if (f) void uploadAndStage(f);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialShareFromHolder]);

  function commitSend() {
    const finalText = textRef.current.trim();
    const att = attachmentRef.current;
    if (!finalText && !att) return; // allow attachment-only
    sendMessage(finalText, att ? fileRecordToMessageAttachment(att) : undefined);
    setText('');
    textRef.current = '';
    setStagedAttachment(null);
  }

  function onPressSend() {
    if (!textRef.current.trim() && !attachmentRef.current) return;
    if (uploading) return;
    if (inputRef.current?.isFocused()) {
      wantSendRef.current = true;
      inputRef.current.blur();
      // onEndEditing will fire after IME commits and call commitSend().
    } else {
      commitSend();
    }
  }

  function handleEndEditing() {
    if (wantSendRef.current) {
      wantSendRef.current = false;
      commitSend();
    }
  }

  return (
    <View style={styles.container}>
      <StagedAttachment
        attachment={attachment}
        uploading={uploading}
        onRemove={() => setStagedAttachment(null)}
      />

      <View style={styles.row}>
        <Pressable
          onPress={pickAndUpload}
          disabled={uploading || attachment !== null}
          style={({ pressed }) => [
            styles.attachBtn,
            (uploading || attachment !== null || pressed) && styles.btnDim,
          ]}
        >
          <Text style={styles.attachTxt}>📎</Text>
        </Pressable>

        <TextInput
          ref={inputRef}
          value={text}
          onChangeText={onChangeText}
          placeholder="Message"
          placeholderTextColor={t.textMuted}
          multiline
          style={styles.input}
          onSubmitEditing={onPressSend}
          onEndEditing={handleEndEditing}
          blurOnSubmit={false}
        />
        <Pressable
          onPress={onPressSend}
          disabled={!canSend}
          style={({ pressed }) => [styles.btn, (!canSend || pressed) && styles.btnDim]}
        >
          <Text style={styles.btnTxt}>Send</Text>
        </Pressable>
      </View>
    </View>
  );
}

function StagedAttachment({
  attachment,
  uploading,
  onRemove,
}: {
  attachment: FileRecord | null;
  uploading: boolean;
  onRemove: () => void;
}) {
  const t = useTheme();
  const styles = useStyles();
  if (!attachment && !uploading) return null;
  return (
    <View style={styles.staged}>
      {uploading ? (
        <>
          <ActivityIndicator color={t.textMuted} />
          <Text style={styles.stagedName}>Uploading…</Text>
        </>
      ) : attachment ? (
        <>
          <Text style={styles.stagedIcon}>📎</Text>
          <View style={styles.stagedText}>
            <Text numberOfLines={1} style={styles.stagedName}>
              {attachment.filename}
            </Text>
            <Text style={styles.stagedSize}>{formatBytes(attachment.size_bytes)}</Text>
          </View>
          <Pressable onPress={onRemove} hitSlop={8}>
            <Text style={styles.stagedRemove}>✕</Text>
          </Pressable>
        </>
      ) : null}
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  container: {
    backgroundColor: t.surfaceSecondary,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: t.borderDefault,
  },
  staged: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: t.spaceSm,
    paddingHorizontal: t.spaceMd,
    paddingTop: t.spaceSm,
  },
  stagedIcon: { fontSize: 16 },
  stagedText: { flex: 1, minWidth: 0 },
  stagedName: { color: t.textPrimary, fontSize: 13 },
  stagedSize: { color: t.textMuted, fontSize: 11, marginTop: 1 },
  stagedRemove: { color: t.textMuted, fontSize: 16, paddingHorizontal: 4 },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    paddingHorizontal: t.spaceSm,
    paddingVertical: t.spaceSm,
  },
  attachBtn: {
    paddingHorizontal: t.spaceSm,
    paddingVertical: t.spaceMd,
    alignSelf: 'flex-end',
  },
  attachTxt: { fontSize: 20 },
  input: {
    flex: 1,
    color: t.textPrimary,
    fontSize: 16,
    backgroundColor: t.surfaceTertiary,
    borderRadius: t.radMd,
    paddingHorizontal: t.spaceMd,
    paddingVertical: t.spaceSm,
    maxHeight: 120,
    minHeight: 40,
  },
  btn: {
    marginLeft: t.spaceSm,
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceMd,
    backgroundColor: t.accent,
    borderRadius: t.radMd,
    alignSelf: 'flex-end',
  },
  btnDim: { opacity: 0.5 },
  btnTxt: { color: t.onAccent, fontWeight: '600' },
}));
