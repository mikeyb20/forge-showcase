import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { ShareIntentProvider } from 'expo-share-intent';
import {
  AuthStore,
  configureSdk,
  errorFromStatus,
  type RefreshResult,
  type WebSocketLike,
} from '@forge/sdk';
import { AuthProvider, PlayerProvider, WebSocketProvider, useAuth } from '@forge/sdk-react';
import { RNStorageAdapter } from './src/adapters/RNStorageAdapter.ts';
import { RNUploadAdapter } from './src/adapters/RNUploadAdapter.ts';
import { RNDownloadAdapter } from './src/adapters/RNDownloadAdapter.ts';
import { ExpoAudioPlayerAdapter } from './src/audio/ExpoAudioPlayerAdapter.ts';
import { RNPlayerPersistence } from './src/audio/RNPlayerPersistence.ts';
import { OnboardingScreen, type OnboardingResult } from './src/screens/OnboardingScreen.tsx';
import { RootLayout, type PendingAuth } from './src/navigation/RootLayout.tsx';
import { useWsLifecycle } from './src/hooks/useWsLifecycle.ts';
import { ThemeProvider } from './src/theme/ThemeProvider.tsx';
import { ThemePrefStore } from './src/state/themePrefStore.ts';
import { ThemePaletteStore } from './src/state/themePaletteStore.ts';
import { ThemeFontStore } from './src/state/themeFontStore.ts';
import { loadAppFonts } from './src/theme/fontFiles.ts';
import { useThemePreference } from './src/theme/useThemePreference.ts';
import { useTheme } from './src/theme/useTheme.ts';
import { ALLOW_HTTP, resolveStoredServer } from './src/config/network.ts';
import { clearBaseUrl, loadBaseUrl } from './src/config/serverStore.ts';
import { ServerSwitchProvider, type ServerSwitch } from './src/config/ServerSwitchContext.tsx';
import { lockPortrait } from './src/hooks/useScreenOrientation.ts';

const DEFAULT_ACCESS_TOKEN_TTL_S = 15 * 60;

// E15: app.json lets the app turn so Calculator → Graph can; everything else is held upright.
lockPortrait();

const storage = new RNStorageAdapter();

// Module-scope singleton: the native AudioPlayer and audio session are created
// once per process, so we share one adapter across mount/unmount of PlayerProvider.
const playerAdapter = new ExpoAudioPlayerAdapter();
// Persists shuffle/repeat/crossfade/volume/muted across app restarts. Hydrated
// at boot before PlayerProvider mounts (the SDK reads it synchronously on init).
const playerPersistence = new RNPlayerPersistence();
// Local source of truth for the theme preference. Hydrated at boot before ThemeProvider mounts
// (it seeds its state synchronously from the store), then written through on toggle.
const themePrefStore = new ThemePrefStore();
const themePaletteStore = new ThemePaletteStore();
const themeFontStore = new ThemeFontStore();

async function rnRefreshFn(
  baseUrl: string,
  refreshToken: string | null,
  signal?: AbortSignal,
): Promise<RefreshResult> {
  const res = await fetch(baseUrl + '/api/v1/auth/refresh', {
    method: 'POST',
    credentials: 'omit',
    headers: { 'Content-Type': 'application/json' },
    body: refreshToken ? JSON.stringify({ refresh_token: refreshToken }) : undefined,
    ...(signal ? { signal } : {}),
  });
  // Typed by status so a 5xx/429 counts as "server unreachable", not "signed out".
  if (!res.ok) throw errorFromStatus(res.status, `refresh failed: ${res.status}`);
  const data = (await res.json()) as {
    access_token: string;
    media_token?: string;
    expires_in?: number;
    refresh_token?: string;
  };
  const result: RefreshResult = {
    accessToken: data.access_token,
    expiresAtMs: Date.now() + (data.expires_in ?? DEFAULT_ACCESS_TOKEN_TTL_S) * 1000,
  };
  if (data.media_token !== undefined) result.mediaToken = data.media_token;
  if (data.refresh_token !== undefined) result.refreshToken = data.refresh_token;
  return result;
}

// E17 (D-129): the app draws edge to edge (app.json edgeToEdgeEnabled), so both bars are
// see-through. Said explicitly: when the library's own detection misses it, the keyboard
// height it reports leaves out the nav bar and the composer stops a 3-button bar short.
const KEYBOARD_EDGE_TO_EDGE = {
  statusBarTranslucent: true,
  navigationBarTranslucent: true,
  preserveEdgeToEdge: true,
} as const;

function computeWsUrl(baseUrl: string): string {
  const u = new URL(baseUrl);
  const protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${u.host}/ws`;
}

// The access token rides in the subprotocol list (SDK wsAuthProtocols), not the URL.
const wsFactory = (url: string, protocols: string[]): WebSocketLike =>
  new WebSocket(url, protocols) as unknown as WebSocketLike;

type Phase =
  | { phase: 'boot' }
  | { phase: 'onboard'; notice?: string; initialUrl?: string }
  | { phase: 'ready'; baseUrl: string; pending: PendingAuth | null };

function configureForBaseUrl(baseUrl: string): void {
  const authStore = new AuthStore({
    storage,
    refreshFn: (rt, signal) => rnRefreshFn(baseUrl, rt, signal),
  });
  configureSdk({
    baseUrl,
    credentialsMode: 'omit',
    authStore,
    uploadAdapter: new RNUploadAdapter(),
    downloadAdapter: new RNDownloadAdapter(),
  });
}

export default function App() {
  const [state, setState] = useState<Phase>({ phase: 'boot' });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await storage.hydrate();
      await playerPersistence.hydrate();
      await themePrefStore.hydrate();
      await themePaletteStore.hydrate();
      await themeFontStore.hydrate();
      // Fonts are bundled, so this is quick; text waits for it to avoid a flash of the old font.
      await loadAppFonts();
      // Apply persisted volume/muted to the shared adapter before the provider
      // mounts so its initial state reflects the user's last session.
      playerAdapter.setVolume(playerPersistence.getVolume());
      playerAdapter.setMuted(playerPersistence.getMuted());
      // N10: a release build drops a saved http:// address (cleartext is off) and re-onboards.
      const stored = resolveStoredServer(await loadBaseUrl(), ALLOW_HTTP);
      if (cancelled) return;
      if (stored.kind === 'none') {
        setState({ phase: 'onboard' });
        return;
      }
      if (stored.kind === 'refused') {
        await clearBaseUrl().catch(() => undefined);
        if (cancelled) return;
        setState({ phase: 'onboard', notice: stored.notice });
        return;
      }
      configureForBaseUrl(stored.baseUrl);
      setState({ phase: 'ready', baseUrl: stored.baseUrl, pending: null });
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (state.phase === 'boot') {
    return (
      <GestureHandlerRootView style={styles.flex}>
        <ThemeProvider store={themePrefStore} paletteStore={themePaletteStore} fontStore={themeFontStore}>
          <BootSplash />
          <ThemedStatusBar />
        </ThemeProvider>
      </GestureHandlerRootView>
    );
  }

  if (state.phase === 'onboard') {
    const onComplete = (result: OnboardingResult) => {
      configureForBaseUrl(result.baseUrl);
      const pending: PendingAuth = result.inviteCode
        ? {
            initialRoute: 'Signup',
            inviteCode: result.inviteCode,
            ...(result.serverName ? { serverName: result.serverName } : {}),
          }
        : {
            initialRoute: 'Login',
            ...(result.serverName ? { serverName: result.serverName } : {}),
          };
      setState({ phase: 'ready', baseUrl: result.baseUrl, pending });
    };
    return (
      <GestureHandlerRootView style={styles.flex}>
        {/* E17: onboarding had no KeyboardProvider, so its invite fields never rose. */}
        <KeyboardProvider {...KEYBOARD_EDGE_TO_EDGE}>
          <SafeAreaProvider>
            <ThemeProvider store={themePrefStore} paletteStore={themePaletteStore} fontStore={themeFontStore}>
              <OnboardingScreen
                onComplete={onComplete}
                {...(state.notice ? { notice: state.notice } : {})}
                {...(state.initialUrl ? { initialUrl: state.initialUrl } : {})}
              />
              <ThemedStatusBar />
            </ThemeProvider>
          </SafeAreaProvider>
        </KeyboardProvider>
      </GestureHandlerRootView>
    );
  }

  const wsUrl = computeWsUrl(state.baseUrl);
  const previousUrl = state.baseUrl;
  const serverSwitch: ServerSwitch = {
    baseUrl: previousUrl,
    changeServer: async () => {
      await clearBaseUrl();
      setState({ phase: 'onboard', initialUrl: previousUrl });
    },
  };
  return (
    <GestureHandlerRootView style={styles.flex}>
      <ShareIntentProvider>
        {/* E17 (D-129): keyboard-controller drives the chat/Assistant/login keyboard avoidance.
            The bars are see-through (edge to edge), said explicitly rather than trusting its
            detection, so the keyboard height it reports always includes the nav bar. */}
        <KeyboardProvider {...KEYBOARD_EDGE_TO_EDGE}>
          <SafeAreaProvider>
            <ThemeProvider store={themePrefStore} paletteStore={themePaletteStore} fontStore={themeFontStore}>
              <ServerSwitchProvider value={serverSwitch}>
                <AuthProvider>
                  <AuthenticatedGate wsUrl={wsUrl} pending={state.pending} />
                </AuthProvider>
              </ServerSwitchProvider>
              <ThemedStatusBar />
            </ThemeProvider>
          </SafeAreaProvider>
        </KeyboardProvider>
      </ShareIntentProvider>
    </GestureHandlerRootView>
  );
}

// Status-bar content color follows the resolved theme (dark glyphs on a light theme).
function ThemedStatusBar() {
  const { mode } = useThemePreference();
  return <StatusBar style={mode === 'light' ? 'dark' : 'light'} />;
}

function BootSplash() {
  const t = useTheme();
  return (
    <View style={[styles.center, { backgroundColor: t.surfacePrimary }]}>
      <ActivityIndicator size="large" color={t.accent} />
    </View>
  );
}

interface AuthenticatedGateProps {
  wsUrl: string;
  pending: PendingAuth | null;
}

function AuthenticatedGate({ wsUrl, pending }: AuthenticatedGateProps) {
  const { isAuthenticated } = useAuth();
  const { wsEnabled } = useWsLifecycle();
  return (
    <WebSocketProvider
      wsUrl={wsUrl}
      webSocketFactory={wsFactory}
      enabled={isAuthenticated && wsEnabled}
    >
      <PlayerProvider adapter={playerAdapter} persistence={playerPersistence}>
        <RootLayout pending={pending} />
      </PlayerProvider>
    </WebSocketProvider>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
});
