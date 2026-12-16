// Screen turning (E15, D-132). The app is held upright; a screen that may turn says so with
// useScreenOrientation('free') and is put back upright when it says 'portrait' or unmounts.
// expo-screen-orientation works on Android and iOS (NF-11), so this needs no platform file.
import { useEffect } from 'react';
import * as ScreenOrientation from 'expo-screen-orientation';
import type { OrientationWish } from '../state/graphLandscape.ts';

/** Hold the app upright. Called once at start (App.tsx) and whenever a turning screen lets go. */
export function lockPortrait(): void {
  ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => undefined);
}

/**
 * 'free' lets the phone turn (it still follows the phone's own auto-rotate setting);
 * 'portrait' holds it upright. Unmounting always holds it upright again.
 */
export function useScreenOrientation(wish: OrientationWish): void {
  useEffect(() => {
    if (wish === 'free') ScreenOrientation.unlockAsync().catch(() => undefined);
    else lockPortrait();
  }, [wish]);
  useEffect(() => lockPortrait, []);
}
