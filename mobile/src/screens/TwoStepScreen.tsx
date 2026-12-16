import { useCallback, useEffect, useState } from 'react';
import { Alert, Linking, Pressable, Share, Text, TextInput, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { ApiError, sessionsApi, twoStepApi } from '@forge/sdk';
import type { TwoStepSetup, TwoStepStatus } from '@forge/sdk';
import { useAuth } from '@forge/sdk-react';
import type { TwoStepScreenProps } from '../navigation/types.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import { KeyboardScroll } from '../components/ui/KeyboardScroll.tsx';
import { useLogoutWithPush } from '../hooks/useLogoutWithPush.ts';
import { pushAdapter } from '../adapters/pushAdapter.ts';

type Mode = 'idle' | 'password' | 'scan' | 'codes' | 'disable' | 'regenerate';

function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 429) return 'Too many attempts. Please try again later.';
    return err.message;
  }
  return 'Something went wrong. Please try again.';
}

/** Settings > Two-step login (public-Forge L3): authenticator app, recovery codes, sign out everywhere. */
export function TwoStepScreen(_props: TwoStepScreenProps) {
  const t = useTheme();
  const styles = useStyles();
  const { user, updateUser } = useAuth();
  const logoutWithPush = useLogoutWithPush(pushAdapter);
  const [status, setStatus] = useState<TwoStepStatus | null>(null);
  const [mode, setMode] = useState<Mode>('idle');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [setup, setSetup] = useState<TwoStepSetup | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const reload = useCallback(
    () => twoStepApi.status().then(setStatus, (e: unknown) => setError(errorText(e))),
    [],
  );
  useEffect(() => {
    void reload();
  }, [reload]);

  const reset = (next: Mode = 'idle') => {
    setMode(next);
    setPassword('');
    setCode('');
    setError('');
  };

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const input = (value: string, onChange: (v: string) => void, placeholder: string, secret = false) => (
    <TextInput
      style={styles.input}
      value={value}
      onChangeText={onChange}
      placeholder={placeholder}
      placeholderTextColor={t.textMuted}
      secureTextEntry={secret}
      autoCapitalize="none"
      autoCorrect={false}
      autoComplete={secret ? 'current-password' : 'one-time-code'}
      editable={!busy}
    />
  );

  const button = (label: string, onPress: () => void, kind: 'primary' | 'secondary' | 'danger' = 'primary') => (
    <Pressable
      style={[kind === 'primary' ? styles.primary : kind === 'danger' ? styles.danger : styles.secondary,
        busy && styles.disabled]}
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
    >
      <Text style={kind === 'secondary' ? styles.secondaryText : styles.primaryText}>{label}</Text>
    </Pressable>
  );

  const signOutEverywhere = () =>
    Alert.alert('Sign out everywhere?', 'Every device signed in to your account is signed out, this one included.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Sign out everywhere',
        style: 'destructive',
        onPress: () =>
          void run(async () => {
            await sessionsApi.revokeMine();
            await logoutWithPush();
          }),
      },
    ]);

  return (
    <KeyboardScroll style={styles.container} contentContainerStyle={styles.content}>
      {error ? <Text style={styles.error}>{error}</Text> : null}

      {mode === 'codes' && (
        <View style={styles.block}>
          <Text style={styles.success}>
            Save these recovery codes somewhere safe. Each one signs you in once if you lose your phone.
            They won't be shown again.
          </Text>
          {codes.map((c) => (
            <Text key={c} style={styles.code}>{c}</Text>
          ))}
          {button('Share or save', () => void Share.share({ message: codes.join('\n') }), 'secondary')}
          {button('I saved them', () => reset())}
        </View>
      )}

      {mode === 'idle' && status && !status.enabled && (
        <View style={styles.block}>
          <Text style={styles.body}>
            Off. Turn it on to ask for a code from an authenticator app after your password.
            {user?.role === 'admin' ? ' Admin pages need it on.' : ''}
          </Text>
          {button('Turn on', () => reset('password'))}
        </View>
      )}

      {mode === 'idle' && status?.enabled && (
        <View style={styles.block}>
          <Text style={styles.body}>
            On. {status.recoveryCodesLeft} recovery code{status.recoveryCodesLeft === 1 ? '' : 's'} left.
          </Text>
          {button('New recovery codes', () => reset('regenerate'), 'secondary')}
          {button('Turn off', () => reset('disable'), 'danger')}
        </View>
      )}

      {mode === 'password' && (
        <View style={styles.block}>
          <Text style={styles.label}>Your password</Text>
          {input(password, setPassword, 'Password', true)}
          {button('Next', () =>
            void run(async () => {
              setSetup(await twoStepApi.setup(password));
              reset('scan');
            }))}
          {button('Cancel', () => reset(), 'secondary')}
        </View>
      )}

      {mode === 'scan' && setup && (
        <View style={styles.block}>
          <Text style={styles.body}>
            Add Forge to your authenticator app, then enter the 6-digit code it shows.
          </Text>
          {button('Open in authenticator app', () =>
            void Linking.openURL(setup.otpauthUri).catch(() =>
              setError('No authenticator app opened it. Copy the key and add it by hand.')), 'secondary')}
          <Text style={styles.label}>Setup key</Text>
          <Text style={styles.code} selectable>{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</Text>
          {button('Copy key', () => void Clipboard.setStringAsync(setup.secret), 'secondary')}
          <Text style={styles.label}>Code from the app</Text>
          {input(code, setCode, '123456')}
          {button('Turn on', () =>
            void run(async () => {
              setCodes(await twoStepApi.enable(code.trim()));
              setSetup(null);
              updateUser({ twoStepEnabled: true });
              reset('codes');
              await reload();
            }))}
          {button('Cancel', () => { setSetup(null); reset(); }, 'secondary')}
        </View>
      )}

      {mode === 'disable' && (
        <View style={styles.block}>
          <Text style={styles.label}>Your password</Text>
          {input(password, setPassword, 'Password', true)}
          <Text style={styles.label}>Code from the app (or a recovery code)</Text>
          {input(code, setCode, '123456')}
          {button('Turn off', () =>
            void run(async () => {
              await twoStepApi.disable(password, code.trim());
              updateUser({ twoStepEnabled: false });
              reset();
              await reload();
            }), 'danger')}
          {button('Cancel', () => reset(), 'secondary')}
        </View>
      )}

      {mode === 'regenerate' && (
        <View style={styles.block}>
          <Text style={styles.body}>Your old recovery codes stop working.</Text>
          <Text style={styles.label}>Code from the app</Text>
          {input(code, setCode, '123456')}
          {button('Make new codes', () =>
            void run(async () => {
              setCodes(await twoStepApi.regenerateRecoveryCodes(code.trim()));
              reset('codes');
              await reload();
            }))}
          {button('Cancel', () => reset(), 'secondary')}
        </View>
      )}

      <View style={[styles.block, styles.divider]}>
        <Text style={styles.body}>
          Lost a phone or used a shared computer? Sign out on every device, this one included.
        </Text>
        {button('Sign out everywhere', signOutEverywhere, 'secondary')}
      </View>
    </KeyboardScroll>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  content: { padding: t.spaceXl, gap: 16 },
  block: { gap: 8 },
  divider: { borderTopWidth: 1, borderTopColor: t.borderDefault, paddingTop: t.spaceLg },
  body: { color: t.textSecondary, fontSize: 14 },
  label: { color: t.textSecondary, fontSize: 13, marginTop: 8 },
  code: { color: t.textPrimary, fontSize: 16, fontFamily: 'monospace' },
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
    backgroundColor: `${t.success}20`,
    padding: t.spaceSm,
    borderRadius: t.radMd,
  },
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
  },
  danger: {
    backgroundColor: t.error,
    paddingVertical: t.spaceLg,
    borderRadius: t.radMd,
    alignItems: 'center',
  },
  secondary: {
    paddingVertical: t.spaceMd,
    borderRadius: t.radMd,
    alignItems: 'center',
    backgroundColor: t.surfaceTertiary,
  },
  disabled: { opacity: 0.6 },
  primaryText: { color: t.onAccent, fontSize: 16, fontWeight: '600' },
  secondaryText: { color: t.textPrimary, fontSize: 15 },
}));
