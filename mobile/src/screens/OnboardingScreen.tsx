import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  Linking,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ALLOW_HTTP, checkServerUrl, parseServerUrl } from '../config/network.ts';
import { saveBaseUrl } from '../config/serverStore.ts';
import { useTheme } from '../theme/useTheme.ts';
import { makeStyles } from '../theme/makeStyles.ts';
import { KeyboardAvoidingScreen } from '../components/ui/KeyboardAvoidingScreen.tsx';

type Mode = 'idle' | 'scanning' | 'manual' | 'validating' | 'error';

export interface OnboardingResult {
  baseUrl: string;
  inviteCode?: string;
  serverName?: string;
}

export interface OnboardingScreenProps {
  onComplete: (result: OnboardingResult) => void;
  /** Shown above the buttons, e.g. why a saved http:// address was dropped. */
  notice?: string;
  /** Pre-fills the manual URL field (the previous server when changing servers). */
  initialUrl?: string;
}

interface QrPayload {
  v: number;
  url: string;
  invite: string;
}

function isQrPayload(value: unknown): value is QrPayload {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return v.v === 1 && typeof v.url === 'string' && typeof v.invite === 'string';
}

type InviteResponse =
  | { valid: true; server_name?: unknown; expires_at?: unknown }
  | { valid: false; reason?: unknown };

function isInviteResponse(body: unknown): body is InviteResponse {
  if (typeof body !== 'object' || body === null) return false;
  return typeof (body as Record<string, unknown>).valid === 'boolean';
}

function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : 'unknown';
}

type PhaseResult = { ok: true } | { ok: false; error: string };
type InviteResult = { ok: true; serverName?: string } | { ok: false; error: string };

async function probeHealth(origin: string): Promise<PhaseResult> {
  try {
    const r = await fetch(origin + '/api/health', { method: 'GET' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const health = (await r.json()) as { status?: unknown };
    if (health.status !== 'ok' && health.status !== 'degraded') {
      throw new Error('Server is not healthy');
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: `Cannot reach server: ${errMessage(e)}` };
  }
}

async function validateInvite(origin: string, code: string): Promise<InviteResult> {
  let r: Response;
  try {
    r = await fetch(origin + '/api/v1/invites/validate?code=' + encodeURIComponent(code));
  } catch (e) {
    return { ok: false, error: `Cannot validate invite: ${errMessage(e)}` };
  }
  if (r.status === 404) return { ok: false, error: 'Invite code not found' };
  if (r.status === 429) {
    return { ok: false, error: 'Server is rate-limiting invite checks. Try again in a moment.' };
  }
  let body: unknown;
  try {
    body = await r.json();
  } catch (e) {
    return { ok: false, error: `Cannot validate invite: ${errMessage(e)}` };
  }
  if (!isInviteResponse(body)) return { ok: false, error: 'Unexpected response from server' };
  if (!body.valid) {
    const reason = typeof body.reason === 'string' ? body.reason : 'unknown';
    return { ok: false, error: `Invite invalid: ${reason}` };
  }
  const result: InviteResult = { ok: true };
  if (typeof body.server_name === 'string') result.serverName = body.server_name;
  return result;
}

async function persistBaseUrl(origin: string): Promise<PhaseResult> {
  try {
    await saveBaseUrl(origin);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: `Failed to save server URL: ${errMessage(e)}` };
  }
}

export function OnboardingScreen({ onComplete, notice, initialUrl }: OnboardingScreenProps) {
  const t = useTheme();
  const styles = useStyles();

  const [mode, setMode] = useState<Mode>('idle');
  const [manualUrl, setManualUrl] = useState(initialUrl ?? '');
  const [manualInvite, setManualInvite] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [permission, requestPermission] = useCameraPermissions();

  useEffect(() => {
    if (mode !== 'scanning' && mode !== 'manual' && mode !== 'error') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setMode('idle');
      setError(null);
      return true;
    });
    return () => sub.remove();
  }, [mode]);

  const failWith = useCallback((message: string) => {
    setError(message);
    setMode('error');
  }, []);

  const validateAndPersist = useCallback(
    async (url: URL, inviteCode: string | null) => {
      setMode('validating');
      setError(null);

      const health = await probeHealth(url.origin);
      if (!health.ok) return failWith(health.error);

      let serverName: string | undefined;
      if (inviteCode) {
        const invite = await validateInvite(url.origin, inviteCode);
        if (!invite.ok) return failWith(invite.error);
        serverName = invite.serverName;
      }

      const persisted = await persistBaseUrl(url.origin);
      if (!persisted.ok) return failWith(persisted.error);

      const result: OnboardingResult = { baseUrl: url.origin };
      if (inviteCode) result.inviteCode = inviteCode;
      if (serverName) result.serverName = serverName;
      onComplete(result);
    },
    [failWith, onComplete],
  );

  const onBarcodeScanned = useCallback(
    (event: { data: string }) => {
      if (mode !== 'scanning') return;
      let payload: unknown;
      try {
        payload = JSON.parse(event.data);
      } catch {
        return failWith('Invalid QR code');
      }
      if (!isQrPayload(payload)) return failWith('Invalid QR code');
      const url = parseServerUrl(payload.url);
      if (url === null) return failWith('Invalid server URL in QR');
      const check = checkServerUrl(url, ALLOW_HTTP);
      if (!check.ok) return failWith(check.error);
      void validateAndPersist(url, payload.invite);
    },
    [failWith, mode, validateAndPersist],
  );

  const onScanPress = useCallback(async () => {
    if (!permission?.granted) {
      const result = await requestPermission();
      if (!result.granted) {
        if (result.canAskAgain === false) {
          Alert.alert(
            'Camera permission required',
            'Open Settings to grant camera access for QR scanning.',
            [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Open Settings', onPress: () => void Linking.openSettings() },
            ],
          );
        }
        return;
      }
    }
    setMode('scanning');
    setError(null);
  }, [permission?.granted, requestPermission]);

  const onManualSubmit = useCallback(() => {
    const url = parseServerUrl(manualUrl);
    if (url === null) {
      setError('Invalid URL format');
      return;
    }
    const check = checkServerUrl(url, ALLOW_HTTP);
    if (!check.ok) {
      setError(check.error);
      return;
    }
    const invite = manualInvite.trim();
    const proceed = () => void validateAndPersist(url, invite.length > 0 ? invite : null);
    if (check.warning) {
      Alert.alert('Insecure connection', check.warning, [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Continue anyway', onPress: proceed },
      ]);
      return;
    }
    proceed();
  }, [manualInvite, manualUrl, validateAndPersist]);

  return (
    <SafeAreaView style={styles.container}>
      {/* Fix list 73, E17: the invite fields and Connect stay above the keyboard. */}
      <KeyboardAvoidingScreen insideBottomSafeArea>
      {mode === 'idle' && (
        <View style={styles.body}>
          <Text style={styles.heading}>Welcome to Forge</Text>
          <Text style={styles.sub}>Connect to your server to get started.</Text>
          {notice ? <Text style={styles.error}>{notice}</Text> : null}
          <Pressable style={styles.primary} onPress={onScanPress}>
            <Text style={styles.primaryText}>Scan QR code</Text>
          </Pressable>
          <Pressable style={styles.secondary} onPress={() => setMode('manual')}>
            <Text style={styles.secondaryText}>Enter server URL manually</Text>
          </Pressable>
        </View>
      )}

      {mode === 'scanning' && (
        <View style={styles.body}>
          {permission?.granted ? (
            <View style={styles.cameraWrap}>
              <CameraView
                style={styles.camera}
                onBarcodeScanned={onBarcodeScanned}
                barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
              />
            </View>
          ) : (
            <View style={styles.body}>
              <Text style={styles.sub}>Camera permission required.</Text>
              <Pressable style={styles.primary} onPress={() => void requestPermission()}>
                <Text style={styles.primaryText}>Grant permission</Text>
              </Pressable>
            </View>
          )}
          <Pressable style={styles.secondary} onPress={() => setMode('idle')}>
            <Text style={styles.secondaryText}>Cancel</Text>
          </Pressable>
        </View>
      )}

      {mode === 'manual' && (
        <View style={styles.body}>
          <Text style={styles.heading}>Server URL</Text>
          <TextInput
            style={styles.input}
            placeholder="https://forge.example.com"
            placeholderTextColor={t.textMuted}
            value={manualUrl}
            onChangeText={setManualUrl}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
          />
          <TextInput
            style={styles.input}
            placeholder="Invite code (optional)"
            placeholderTextColor={t.textMuted}
            value={manualInvite}
            onChangeText={setManualInvite}
            autoCapitalize="none"
            autoCorrect={false}
          />
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <Pressable style={styles.primary} onPress={onManualSubmit}>
            <Text style={styles.primaryText}>Continue</Text>
          </Pressable>
          <Pressable style={styles.secondary} onPress={() => setMode('idle')}>
            <Text style={styles.secondaryText}>Back</Text>
          </Pressable>
        </View>
      )}

      {mode === 'validating' && (
        <View style={styles.body}>
          <ActivityIndicator size="large" color={t.accent} />
          <Text style={styles.sub}>Validating…</Text>
        </View>
      )}

      {mode === 'error' && (
        <View style={styles.body}>
          <Text style={styles.error}>{error ?? 'Something went wrong'}</Text>
          <Pressable style={styles.primary} onPress={() => setMode('idle')}>
            <Text style={styles.primaryText}>Retry</Text>
          </Pressable>
        </View>
      )}
      </KeyboardAvoidingScreen>
    </SafeAreaView>
  );
}

const useStyles = makeStyles((t) => ({
  container: { flex: 1, backgroundColor: t.surfacePrimary },
  body: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: t.spaceXl, gap: 16 },
  heading: { color: t.textPrimary, fontSize: 28, fontWeight: '600' },
  sub: { color: t.textSecondary, fontSize: 16, textAlign: 'center' },
  error: { color: t.error, fontSize: 16, textAlign: 'center' },
  primary: {
    backgroundColor: t.accent,
    paddingHorizontal: t.spaceXl,
    paddingVertical: t.spaceMd,
    borderRadius: t.radMd,
    minWidth: 220,
    alignItems: 'center',
  },
  primaryText: { color: t.onAccent, fontSize: 16, fontWeight: '600' },
  secondary: {
    paddingHorizontal: t.spaceXl,
    paddingVertical: t.spaceMd,
    minWidth: 220,
    alignItems: 'center',
  },
  secondaryText: { color: t.textSecondary, fontSize: 16 },
  input: {
    width: '100%',
    backgroundColor: t.surfaceTertiary,
    color: t.textPrimary,
    paddingHorizontal: t.spaceLg,
    paddingVertical: t.spaceMd,
    borderRadius: t.radMd,
    fontSize: 16,
  },
  cameraWrap: { width: '100%', aspectRatio: 1, borderRadius: t.radLg, overflow: 'hidden' },
  camera: { flex: 1 },
}));
