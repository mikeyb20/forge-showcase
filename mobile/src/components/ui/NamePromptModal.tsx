import { Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { OVERLAY_SCRIM } from '../../theme/constants.ts';
import { makeStyles } from '../../theme/makeStyles.ts';
import { useTheme } from '../../theme/useTheme.ts';
import { padForClip } from '../../state/textPad.ts';

interface NamePromptModalProps {
  visible: boolean;
  /** "New playlist", "New folder". */
  title: string;
  name: string;
  busy: boolean;
  /** The button's label, e.g. "Create". */
  submitLabel?: string;
  busyLabel?: string;
  error?: string | null;
  onChangeName: (s: string) => void;
  onSubmit: () => void;
  onClose: () => void;
}

/**
 * A small "name it" dialog (Android has no Alert.prompt): one field, Cancel and a submit
 * button. The keyboard's Done key submits too, so the button never has to be found under it.
 */
export function NamePromptModal(p: NamePromptModalProps) {
  const t = useTheme();
  const styles = useStyles();
  const submitDisabled = p.busy || p.name.trim().length === 0;
  const submit = () => {
    if (!submitDisabled) p.onSubmit();
  };
  return (
    <Modal visible={p.visible} transparent animationType="fade" onRequestClose={p.onClose}>
      <Pressable style={styles.backdrop} onPress={p.onClose}>
        <Pressable style={styles.card} onPress={(e) => e.stopPropagation()}>
          <Text style={styles.title}>{padForClip(p.title)}</Text>
          <TextInput
            autoFocus
            placeholder="Name"
            placeholderTextColor={t.textMuted}
            value={p.name}
            onChangeText={p.onChangeName}
            style={styles.input}
            maxLength={255}
            returnKeyType="done"
            onSubmitEditing={submit}
            accessibilityLabel={`${p.title}: name`}
          />
          {p.error ? <Text style={styles.error}>{padForClip(p.error)}</Text> : null}
          <View style={styles.actions}>
            <Pressable onPress={p.onClose} style={styles.btn} accessibilityRole="button">
              <Text style={styles.btnTxt}>{padForClip('Cancel')}</Text>
            </Pressable>
            <Pressable
              onPress={submit}
              disabled={submitDisabled}
              accessibilityRole="button"
              style={[styles.btn, styles.btnPrimary, submitDisabled && styles.btnDisabled]}
            >
              <Text style={styles.btnPrimaryTxt}>
                {padForClip(p.busy ? (p.busyLabel ?? 'Creating…') : (p.submitLabel ?? 'Create'))}
              </Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const useStyles = makeStyles((t) => ({
  backdrop: {
    flex: 1,
    backgroundColor: OVERLAY_SCRIM,
    justifyContent: 'center',
    paddingHorizontal: t.spaceXl,
  },
  card: { backgroundColor: t.surfaceTertiary, borderRadius: t.radMd, padding: 18 },
  title: { color: t.textPrimary, fontSize: 16, fontWeight: '600', marginBottom: 12 },
  input: {
    backgroundColor: t.surfacePrimary,
    color: t.textPrimary,
    fontSize: 15,
    padding: t.spaceMd,
    borderRadius: t.radSm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.borderDefault,
  },
  error: { color: t.error, marginTop: t.spaceSm, fontSize: 14 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', marginTop: t.spaceLg, gap: 8 },
  btn: { paddingHorizontal: t.spaceLg, paddingVertical: t.spaceSm, borderRadius: 4 },
  btnTxt: { color: t.textMuted, fontSize: 14 },
  btnPrimary: { backgroundColor: t.accent },
  btnPrimaryTxt: { color: t.onAccent, fontSize: 14, fontWeight: '500' },
  btnDisabled: { opacity: 0.5 },
}));
