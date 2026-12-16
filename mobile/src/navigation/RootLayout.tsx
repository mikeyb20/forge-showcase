import { useEffect } from 'react';
import { ActivityIndicator, AppState, StyleSheet, Text, View } from 'react-native';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { ChatUnreadProvider, useAuth } from '@forge/sdk-react';
import { useTheme } from '../theme/useTheme.ts';
import { ConnectionBanner } from '../components/ConnectionBanner.tsx';
import { Button } from '../components/ui/Button.tsx';
import { NotificationBanner } from '../components/NotificationBanner.tsx';
import { PushRegistrationGate } from '../components/PushRegistrationGate.tsx';
import { ShareIntentGate } from '../components/ShareIntentGate.tsx';
import { BottomTabs } from './BottomTabs.tsx';
import { navigationRef } from './navigationRef.ts';
import { LoginScreen } from '../screens/LoginScreen.tsx';
import { SignupScreen } from '../screens/SignupScreen.tsx';
import { NowPlayingScreen } from '../screens/NowPlayingScreen.tsx';
import { QueueScreen } from '../screens/QueueScreen.tsx';
import { SearchScreen } from '../screens/SearchScreen.tsx';
import { ShareTargetScreen } from '../screens/ShareTargetScreen.tsx';
import { CaptureScreen } from '../screens/CaptureScreen.tsx';
import type { AuthStackParamList, RootStackParamList } from './types.ts';

export interface PendingAuth {
  initialRoute: 'Login' | 'Signup';
  inviteCode?: string;
  serverName?: string;
}

export interface RootLayoutProps {
  pending?: PendingAuth | null;
}

const AuthStack = createNativeStackNavigator<AuthStackParamList>();
const RootStack = createNativeStackNavigator<RootStackParamList>();

export function RootLayout({ pending }: RootLayoutProps) {
  const { isAuthenticated, isLoading } = useAuth();

  if (isLoading) {
    return <AuthLoading />;
  }

  return (
    <NavigationContainer ref={navigationRef}>
      {/* The banner shows the WebSocket state, which only runs when signed in;
          on Login it would read "No connection" for good. */}
      {isAuthenticated ? <ConnectionBanner /> : null}
      <NotificationBanner />
      {isAuthenticated ? (
        <ChatUnreadProvider>
          <View style={styles.flex}>
            <PushRegistrationGate />
            <ShareIntentGate />
            <View style={styles.flex}>
              <RootStack.Navigator screenOptions={{ headerShown: false }}>
                <RootStack.Screen name="Tabs" component={BottomTabs} />
                <RootStack.Group screenOptions={{ presentation: 'modal' }}>
                  <RootStack.Screen name="NowPlaying" component={NowPlayingScreen} />
                  <RootStack.Screen name="Queue" component={QueueScreen} />
                  <RootStack.Screen name="Search" component={SearchScreen} />
                  <RootStack.Screen name="ShareTarget" component={ShareTargetScreen} />
                  <RootStack.Screen name="Capture" component={CaptureScreen} />
                </RootStack.Group>
              </RootStack.Navigator>
            </View>
          </View>
        </ChatUnreadProvider>
      ) : (
        <AuthStack.Navigator
          screenOptions={{ headerShown: false }}
          initialRouteName={pending?.initialRoute ?? 'Login'}
        >
          <AuthStack.Screen
            name="Login"
            component={LoginScreen}
            initialParams={
              pending?.serverName ? { serverName: pending.serverName } : undefined
            }
          />
          <AuthStack.Screen
            name="Signup"
            component={SignupScreen}
            initialParams={
              pending && (pending.inviteCode || pending.serverName)
                ? {
                    ...(pending.inviteCode ? { inviteCode: pending.inviteCode } : {}),
                    ...(pending.serverName ? { serverName: pending.serverName } : {}),
                  }
                : undefined
            }
          />
        </AuthStack.Navigator>
      )}
    </NavigationContainer>
  );
}

// Shown while the stored session is checked. If the server can't be reached
// the check keeps retrying (the user stays signed in); coming back to the app
// or tapping Retry checks again right away.
function AuthLoading() {
  const t = useTheme();
  const { connectionError, retrySession } = useAuth();

  useEffect(() => {
    if (!connectionError) return;
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') retrySession();
    });
    return () => sub.remove();
  }, [connectionError, retrySession]);

  return (
    <View style={[styles.loading, { backgroundColor: t.surfacePrimary }]}>
      <ActivityIndicator size="large" color={t.accent} />
      {connectionError ? (
        <View style={styles.offline}>
          <Text style={[styles.offlineTitle, { color: t.textPrimary }]}>Can't reach Forge</Text>
          <Text style={[styles.offlineBody, { color: t.textMuted }]}>
            Still signed in. Retrying when the connection is back.
          </Text>
          <Button variant="secondary" label="Retry now" onPress={retrySession} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  loading: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  offline: { marginTop: 24, alignItems: 'center', gap: 8, paddingHorizontal: 32 },
  offlineTitle: { fontSize: 17, fontWeight: '600' },
  offlineBody: { fontSize: 14, textAlign: 'center', marginBottom: 8 },
});
