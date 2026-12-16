import { useEffect } from 'react';
import { Alert } from 'react-native';
import { useShareIntentContext } from 'expo-share-intent';
import { navigationRef } from '../navigation/navigationRef.ts';
import { shareFilesToUploadInputs } from '../state/shareTarget.ts';
import { captureFromShare } from '../state/shareCapture.ts';

// Mounted in RootLayout's authenticated branch: once the user is logged in and
// navigationRef is ready, a captured share routes to the ShareTarget modal (files) or the
// Capture modal (text, links). A share made while signed out is held by
// ShareIntentProvider (App.tsx) until sign-in mounts this (AC-22).
export function ShareIntentGate() {
  const { hasShareIntent, shareIntent, resetShareIntent, error } = useShareIntentContext();

  // The native module reports unreadable shares via onError instead of crashing;
  // surface it so a failed share gives feedback rather than silently doing nothing.
  useEffect(() => {
    if (!error) return;
    Alert.alert('Share failed', "That item couldn't be shared into Forge.");
    resetShareIntent();
  }, [error, resetShareIntent]);

  useEffect(() => {
    if (!hasShareIntent) return;
    const files = shareIntent.files ?? [];
    // Files and images keep today's upload flow (AC-21); text and links go to Capture,
    // which saves them to the inbox (F-05).
    let target: () => void;
    if (files.length > 0) {
      const inputs = shareFilesToUploadInputs(files);
      target = () => navigationRef.navigate('ShareTarget', { inputs });
    } else {
      const draft = captureFromShare(shareIntent);
      if (!draft) {
        resetShareIntent(); // empty share: nothing to save
        return;
      }
      target = () => navigationRef.navigate('Capture', { draft });
    }
    // On a cold-start share the NavigationContainer isn't ready the instant this
    // gate mounts; retry until it is so we don't reset (and drop) the share early.
    let cancelled = false;
    const route = () => {
      if (cancelled) return;
      if (navigationRef.isReady()) {
        target();
        resetShareIntent();
      } else {
        setTimeout(route, 100);
      }
    };
    route();
    return () => {
      cancelled = true;
    };
  }, [hasShareIntent, shareIntent, resetShareIntent]);

  return null;
}
