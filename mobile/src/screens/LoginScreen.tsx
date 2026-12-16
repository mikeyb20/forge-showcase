import { useCallback, useState } from 'react';
import { Alert, Pressable, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '@forge/sdk-react';
import { useTheme } from '../theme/useTheme.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import type { LoginScreenProps } from '../navigation/types.ts';
import { padForClip } from '../state/textPad.ts';
import { BrandHeader } from '../components/BrandHeader.tsx';
import { useShareIntentContext } from 'expo-share-intent';
import { useServerSwitch } from '../config/ServerSwitchContext.tsx';
import { loginErrorMessage } from '../state/loginErrors.ts';
import { KeyboardAvoidingScreen } from '../components/ui/KeyboardAvoidingScreen.tsx';

export function LoginScreen({ navigation, route }: LoginScreenProps) {
  const { login, twoStepPending, completeTwoStep, cancelTwoStep } = useAuth();
  const server = useServerSwitch();
  const [code, setCode] = useState('');
  const t = useTheme();
  const styles = useStyles();
  const [usernameOrEmail, setUsernameOrEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const serverName = route.params?.serverName;
  // AC-22: a share made while signed out waits in ShareIntentProvider until sign-in.
  const { hasShareIntent } = useShareIntentContext();

  const onSubmit = useCallback(async () => {
    if (submitting) return;
    setError('');
    setSubmitting(true);
    try {
      const outcome = await login(usernameOrEmail, password);
      // Two-step on: the code field shows next (signed in: the app moves on).
      if (outcome === 'twoStep') {
        setPassword('');
        setSubmitting(false);
      }
    } catch (err) {
      setError(loginErrorMessage(err, 'password'));
      setSubmitting(false);
    }
  }, [login, password, submitting, usernameOrEmail]);

  const onCode = useCallback(async () => {
    if (submitting) return;
    setError('');
    setSubmitting(true);
    try {
      await completeTwoStep(code);
    } catch (err) {
      setError(loginErrorMessage(err, 'code'));
      setCode('');
      setSubmitting(false);
    }
  }, [code, completeTwoStep, submitting]);

  const onChangeServer = useCallback(() => {
    if (!server) return;
    Alert.alert('Change server?', `Connect to another Forge instead of ${server.baseUrl}.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Change server', onPress: () => void server.changeServer() },
    ]);
  }, [server]);

  return (
    <SafeAreaView style={styles.container} edges={['bottom', 'left', 'right']}>
      <BrandHeader />
      {/* E17: the same keyboard padding as chat; the SafeAreaView pads the bottom inset. */}
      <KeyboardAvoidingScreen insideBottomSafeArea>
        <View style={styles.body}>
          <Text style={styles.heading}>Log in</Text>
          {serverName ? <Text style={styles.sub}>to {serverName}</Text> : null}
          {hasShareIntent ? (
            <Text style={styles.sub}>Log in to save what you shared. It will be waiting.</Text>
          ) : null}
          {error ? <Text style={styles.error}>{error}</Text> : null}
          {twoStepPending ? (
            <>
              <Text style={styles.sub}>
                Enter the 6-digit code from your authenticator app, or a recovery code.
              </Text>
              <TextInput
                style={styles.input}
                placeholder="Code"
                placeholderTextColor={t.textMuted}
                value={code}
                onChangeText={setCode}
                autoCapitalize="characters"
                autoCorrect={false}
                autoComplete="one-time-code"
                textContentType="oneTimeCode"
                keyboardType="default"
                maxLength={20}
                editable={!submitting}
                returnKeyType="go"
                onSubmitEditing={() => void onCode()}
              />
              <Pressable
                style={[styles.primary, submitting && styles.primaryDisabled]}
                onPress={onCode}
                disabled={submitting}
              >
                <Text style={styles.primaryText}>{submitting ? 'Checking…' : 'Continue'}</Text>
              </Pressable>
              <Pressable
                style={styles.secondary}
                onPress={() => {
                  cancelTwoStep();
                  setCode('');
                  setError('');
                }}
                disabled={submitting}
              >
                <Text style={styles.secondaryText}>{padForClip('Back to password')}</Text>
              </Pressable>
            </>
          ) : (
            <>
              <TextInput
                style={styles.input}
                placeholder="Username or email"
                placeholderTextColor={t.textMuted}
                value={usernameOrEmail}
                onChangeText={setUsernameOrEmail}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="username"
                editable={!submitting}
              />
              <TextInput
                style={styles.input}
                placeholder="Password"
                placeholderTextColor={t.textMuted}
                value={password}
                onChangeText={setPassword}
                secureTextEntry
                autoComplete="current-password"
                editable={!submitting}
              />
              <Pressable
                style={[styles.primary, submitting && styles.primaryDisabled]}
                onPress={onSubmit}
                disabled={submitting}
              >
                <Text style={styles.primaryText}>{submitting ? 'Logging in…' : 'Log in'}</Text>
              </Pressable>
              <Pressable
                style={styles.secondary}
                onPress={() => navigation.navigate('Signup')}
                disabled={submitting}
              >
                <Text style={styles.secondaryText}>{padForClip('Have an invite? Sign up')}</Text>
              </Pressable>
            </>
          )}
          {server ? (
            <Pressable style={styles.secondary} onPress={onChangeServer} disabled={submitting}>
              <Text style={styles.secondaryText}>{padForClip('Change server')}</Text>
            </Pressable>
          ) : null}
        </View>
      </KeyboardAvoidingScreen>
    </SafeAreaView>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  flex: { flex: 1 },
  body: { flex: 1, justifyContent: 'center', padding: t.spaceXl, gap: 12 },
  heading: { color: t.textPrimary, fontSize: 28, fontWeight: '600', textAlign: 'center' },
  sub: { color: t.textSecondary, fontSize: 14, textAlign: 'center', marginBottom: 8 },
  error: {
    color: t.error,
    fontSize: 14,
    textAlign: 'center',
    backgroundColor: `${t.error}20`,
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
    marginTop: t.spaceSm,
  },
  primaryDisabled: { opacity: 0.6 },
  primaryText: { color: t.onAccent, fontSize: 16, fontWeight: '600' },
  secondary: { paddingVertical: t.spaceMd, alignItems: 'center' },
  secondaryText: { color: t.textSecondary, fontSize: 14 },
}));
