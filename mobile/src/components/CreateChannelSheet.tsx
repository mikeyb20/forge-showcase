import { useState } from 'react';
import {
  Modal,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useChat } from '@forge/sdk-react';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import { OVERLAY_SCRIM } from '../theme/constants.ts';
import { padForClip } from '../state/textPad.ts';

export interface CreateChannelSheetProps {
  visible: boolean;
  onClose: () => void;
}

export function CreateChannelSheet({ visible, onClose }: CreateChannelSheetProps) {
  const styles = useStyles();
  const { createChannel } = useChat();
  // Keep the action row above the Android system-nav zone (Modal ignores SafeAreaView).
  const insets = useSafeAreaInsets();
  const [name, setName] = useState('');
  const [isPublic, setIsPublic] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setName('');
    setIsPublic(true);
    setError(null);
  }

  function close() {
    if (submitting) return;
    reset();
    onClose();
  }

  async function submit() {
    const trimmed = name.trim();
    if (trimmed.length === 0) {
      setError('Name is required');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await createChannel(trimmed, isPublic);
      reset();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to create channel');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close}>
      <Pressable style={styles.backdrop} onPress={close}>
        <Pressable
          style={[styles.sheet, { paddingBottom: Math.max(32, 16 + insets.bottom) }]}
          onPress={() => undefined}
        >
          <SheetForm
            name={name}
            onChangeName={setName}
            isPublic={isPublic}
            onChangePublic={setIsPublic}
            error={error}
            submitting={submitting}
            onCancel={close}
            onSubmit={submit}
          />
        </Pressable>
      </Pressable>
    </Modal>
  );
}

interface SheetFormProps {
  name: string;
  onChangeName: (v: string) => void;
  isPublic: boolean;
  onChangePublic: (v: boolean) => void;
  error: string | null;
  submitting: boolean;
  onCancel: () => void;
  onSubmit: () => void;
}

function SheetForm({
  name,
  onChangeName,
  isPublic,
  onChangePublic,
  error,
  submitting,
  onCancel,
  onSubmit,
}: SheetFormProps) {
  const t = useTheme();
  const styles = useStyles();
  const canSubmit = !submitting && name.trim().length > 0;
  return (
    <View>
      <Text style={styles.title}>New channel</Text>
      <TextInput
        value={name}
        onChangeText={onChangeName}
        placeholder="Channel name"
        placeholderTextColor={t.textMuted}
        style={styles.input}
        maxLength={64}
        autoFocus
        editable={!submitting}
      />
      <View style={styles.row}>
        <Text style={styles.label}>{padForClip('Public')}</Text>
        <Switch
          value={isPublic}
          onValueChange={onChangePublic}
          disabled={submitting}
          trackColor={{ true: t.accent, false: t.surfaceTertiary }}
          thumbColor="#fff"
        />
      </View>
      {error && <Text style={styles.err}>{error}</Text>}
      <View style={styles.actions}>
        <Pressable onPress={onCancel} disabled={submitting} style={styles.btn}>
          <Text style={styles.btnTxt}>{padForClip('Cancel')}</Text>
        </Pressable>
        <Pressable
          onPress={onSubmit}
          disabled={!canSubmit}
          style={[styles.btn, styles.btnPrimary, !canSubmit && styles.btnDim]}
        >
          <Text style={[styles.btnTxt, styles.btnPrimaryTxt]}>
            {padForClip(submitting ? 'Creating…' : 'Create')}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  backdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: OVERLAY_SCRIM },
  sheet: {
    backgroundColor: t.surfaceSecondary,
    padding: t.spaceLg,
    paddingBottom: t.space2xl,
    borderTopLeftRadius: t.radXl,
    borderTopRightRadius: t.radXl,
  },
  title: { color: t.textPrimary, fontSize: 18, fontWeight: '600', marginBottom: 12 },
  input: {
    color: t.textPrimary,
    fontSize: 16,
    backgroundColor: t.surfaceTertiary,
    borderRadius: t.radMd,
    paddingHorizontal: t.spaceMd,
    paddingVertical: t.spaceMd,
    marginBottom: t.spaceMd,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: t.spaceSm,
    marginBottom: t.spaceSm,
  },
  label: { color: t.textPrimary, fontSize: 15 },
  err: { color: t.error, fontSize: 13, marginBottom: 8 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  btn: {
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceMd,
    borderRadius: t.radMd,
    minWidth: 92,
    alignItems: 'center',
  },
  btnPrimary: { backgroundColor: t.accent },
  btnDim: { opacity: 0.5 },
  btnTxt: { color: t.textSecondary, fontSize: 15 },
  btnPrimaryTxt: { color: t.onAccent, fontWeight: '600' },
}));
