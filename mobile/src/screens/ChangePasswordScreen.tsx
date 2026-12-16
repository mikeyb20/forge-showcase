import { useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput } from 'react-native';
import { ApiError, MIN_PASSWORD_LENGTH, usersApi } from '@forge/sdk';
import { validatePasswordChange } from '../state/passwordValidation.ts';
import type { ChangePasswordScreenProps } from '../navigation/types.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import { KeyboardScroll } from '../components/ui/KeyboardScroll.tsx';

export function ChangePasswordScreen(_props: ChangePasswordScreenProps) {
  const t = useTheme();
  const styles = useStyles();
  const nextRef = useRef<TextInput>(null);
  const confirmRef = useRef<TextInput>(null);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function submit() {
    setSuccess('');
    const invalid = validatePasswordChange(current, next, confirm);
    if (invalid) {
      setError(invalid);
      return;
    }
    setError('');
    setSubmitting(true);
    try {
      await usersApi.changePassword({ currentPassword: current, newPassword: next });
      setCurrent('');
      setNext('');
      setConfirm('');
      setSuccess('Password updated');
      setSubmitting(false);
    } catch (e) {
      const wrongCurrent = e instanceof ApiError && (e.status === 400 || e.status === 401);
      setError(
        wrongCurrent ? 'Current password is incorrect' : 'Something went wrong. Please try again.',
      );
      setSubmitting(false);
    }
  }

  return (
    <KeyboardScroll style={styles.container} contentContainerStyle={styles.content}>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {success ? <Text style={styles.success}>{success}</Text> : null}

      <Text style={styles.label}>Current password</Text>
      <TextInput
        style={styles.input}
        value={current}
        onChangeText={setCurrent}
        placeholder="Current password"
        placeholderTextColor={t.textMuted}
        secureTextEntry
        autoCapitalize="none"
        editable={!submitting}
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={() => nextRef.current?.focus()}
      />

      <Text style={styles.label}>New password</Text>
      <TextInput
        ref={nextRef}
        style={styles.input}
        value={next}
        onChangeText={setNext}
        placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
        placeholderTextColor={t.textMuted}
        secureTextEntry
        autoCapitalize="none"
        editable={!submitting}
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={() => confirmRef.current?.focus()}
      />

      <Text style={styles.label}>Confirm new password</Text>
      <TextInput
        ref={confirmRef}
        style={styles.input}
        value={confirm}
        onChangeText={setConfirm}
        placeholder="Re-enter new password"
        placeholderTextColor={t.textMuted}
        secureTextEntry
        autoCapitalize="none"
        editable={!submitting}
        returnKeyType="go"
        onSubmitEditing={() => void submit()}
      />

      <Pressable
        style={[styles.primary, submitting && styles.primaryDisabled]}
        onPress={submit}
        disabled={submitting}
      >
        <Text style={styles.primaryText}>{submitting ? 'Updating…' : 'Update password'}</Text>
      </Pressable>
    </KeyboardScroll>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  content: { padding: t.spaceXl, gap: 8 },
  error: {
    color: t.error,
    fontSize: 14,
    textAlign: 'center',
    backgroundColor: `${t.error}20`,
    padding: t.spaceSm,
    borderRadius: t.radMd,
  },
  success: {
    color: t.success,
    fontSize: 14,
    textAlign: 'center',
    backgroundColor: `${t.success}20`,
    padding: t.spaceSm,
    borderRadius: t.radMd,
  },
  label: { color: t.textSecondary, fontSize: 13, marginTop: 8 },
  input: {
    backgroundColor: t.surfaceTertiary,
    color: t.textPrimary,
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceMd,
    borderRadius: t.radMd,
    fontSize: 16,
  },
  primary: {
    backgroundColor: t.accent,
    paddingVertical: t.spaceLg,
    borderRadius: t.radMd,
    alignItems: 'center',
    marginTop: t.spaceLg,
  },
  primaryDisabled: { opacity: 0.6 },
  primaryText: { color: t.onAccent, fontSize: 16, fontWeight: '600' },
}));
