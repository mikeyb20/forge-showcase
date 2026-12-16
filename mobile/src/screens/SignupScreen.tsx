import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '@forge/sdk-react';
import { ApiError } from '@forge/sdk';
import type { SignupScreenProps } from '../navigation/types.ts';
import { useTheme } from '../theme/useTheme.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { padForClip } from '../state/textPad.ts';
import { BrandHeader } from '../components/BrandHeader.tsx';
import { signupFieldErrors, type SignupFieldErrors } from '../state/signupErrors.ts';
import { KeyboardScroll } from '../components/ui/KeyboardScroll.tsx';

export function SignupScreen({ navigation, route }: SignupScreenProps) {
  const t = useTheme();
  const styles = useStyles();

  const { signup } = useAuth();
  const prefillInvite = route.params?.inviteCode ?? '';
  const serverName = route.params?.serverName;

  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState(prefillInvite);
  const [errors, setErrors] = useState<SignupFieldErrors>({});
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = useCallback(async () => {
    if (submitting) return;
    setErrors({});
    setSubmitting(true);
    try {
      await signup({ username, email, password, inviteCode });
    } catch (err) {
      if (err instanceof ApiError) {
        setErrors(signupFieldErrors(err));
      } else {
        setErrors({ general: 'Something went wrong. Please try again.' });
      }
      setSubmitting(false);
    }
  }, [email, inviteCode, password, signup, submitting, username]);

  return (
    <SafeAreaView style={styles.container} edges={['bottom', 'left', 'right']}>
      <BrandHeader />
      {/* Fix list 73: the form scrolls the field you type in above the keyboard. */}
      <KeyboardScroll contentContainerStyle={styles.body}>
        <Text style={styles.heading}>Sign up</Text>
        {serverName ? <Text style={styles.sub}>for {serverName}</Text> : null}
        {errors.general ? <Text style={styles.error}>{errors.general}</Text> : null}

        <TextInput
          style={styles.input}
          placeholder="Username"
          placeholderTextColor={t.textMuted}
          value={username}
          onChangeText={setUsername}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="username"
          editable={!submitting}
        />
        {errors.username ? <Text style={styles.fieldError}>{errors.username}</Text> : null}

        <TextInput
          style={styles.input}
          placeholder="Email"
          placeholderTextColor={t.textMuted}
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="email-address"
          autoComplete="email"
          editable={!submitting}
        />
        {errors.email ? <Text style={styles.fieldError}>{errors.email}</Text> : null}

        <TextInput
          style={styles.input}
          placeholder="Password"
          placeholderTextColor={t.textMuted}
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoComplete="new-password"
          editable={!submitting}
        />
        {errors.password ? <Text style={styles.fieldError}>{errors.password}</Text> : null}

        <TextInput
          style={styles.input}
          placeholder="Invite code"
          placeholderTextColor={t.textMuted}
          value={inviteCode}
          onChangeText={setInviteCode}
          autoCapitalize="none"
          autoCorrect={false}
          editable={!submitting}
          returnKeyType="go"
          onSubmitEditing={() => void onSubmit()}
        />
        {errors.inviteCode ? <Text style={styles.fieldError}>{errors.inviteCode}</Text> : null}

        <Pressable
          style={[styles.primary, submitting && styles.primaryDisabled]}
          onPress={onSubmit}
          disabled={submitting}
        >
          <Text style={styles.primaryText}>{submitting ? 'Signing up…' : 'Sign up'}</Text>
        </Pressable>
        <Pressable
          style={styles.secondary}
          onPress={() => navigation.navigate('Login')}
          disabled={submitting}
        >
          <Text style={styles.secondaryText}>{padForClip('Already have an account? Log in')}</Text>
        </Pressable>
      </KeyboardScroll>
    </SafeAreaView>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  body: { flexGrow: 1, justifyContent: 'center', padding: t.spaceXl, gap: 8 },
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
  fieldError: { color: t.error, fontSize: 12, marginTop: -4, marginLeft: 4 },
  input: {
    backgroundColor: t.surfaceTertiary,
    color: t.textPrimary,
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceMd,
    borderRadius: t.radMd,
    fontSize: 16,
    marginTop: t.spaceXs,
  },
  primary: {
    backgroundColor: t.accent,
    paddingVertical: t.spaceLg,
    borderRadius: t.radMd,
    alignItems: 'center',
    marginTop: t.spaceMd,
  },
  primaryDisabled: { opacity: 0.6 },
  primaryText: { color: t.onAccent, fontSize: 16, fontWeight: '600' },
  secondary: { paddingVertical: t.spaceMd, alignItems: 'center' },
  secondaryText: { color: t.textSecondary, fontSize: 14 },
}));
