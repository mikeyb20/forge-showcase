import { useCallback, useEffect, useState } from 'react';
import { ensureDeckGraph } from './audioGraph.ts';
import { isFlat, loadDeckSettings } from './settings.ts';
import { isTypingTarget } from '../utils/keyboard.ts';

/**
 * True on iPhone/iPad/iPod WebKit (iPadOS reports itself as a Mac, so a Mac
 * with a touch screen counts too). iOS stops media that is routed through Web
 * Audio when the screen locks or the app goes to the background, while a plain
 * <audio> element keeps playing; so on iOS the graph is only attached when the
 * user opens the deck, never as a background job for a saved EQ.
 */
export function isIOSWebKit(
  nav: Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'> | undefined = globalThis.navigator,
): boolean {
  if (!nav) return false;
  if (/iPhone|iPad|iPod/.test(nav.userAgent)) return true;
  return nav.platform === 'MacIntel' && nav.maxTouchPoints > 1;
}

const GESTURES = ['pointerdown', 'keydown'] as const;

/**
 * Open/close state for the Forge Deck, the D hotkey, and one background job:
 * a saved, non-flat EQ should shape the sound even when the deck is closed.
 *
 * The audio graph is only ever attached inside a user gesture: the deck toggle
 * (click or D), or, for a saved EQ, the first pointerdown/keydown on the page.
 * Attaching from the media `play` event (not a gesture) left WebKit's
 * AudioContext suspended, which silenced playback. The saved-EQ job is skipped
 * on iOS (see `isIOSWebKit`).
 */
export function useDeckToggle(audioRef: React.RefObject<HTMLAudioElement | null>) {
  const [open, setOpen] = useState(false);

  const attach = useCallback(() => {
    const s = loadDeckSettings();
    ensureDeckGraph(audioRef.current, { eq: s.eq, smoothing: s.smoothing });
  }, [audioRef]);

  const toggle = useCallback(() => {
    // Called from the click / key handler, so the context starts inside the gesture.
    // A no-op when already attached (closing implies it was opened before).
    attach();
    setOpen((o) => !o);
  }, [attach]);
  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target)) return;
      if (e.key === 'd' || e.key === 'D') {
        e.preventDefault();
        toggle();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle]);

  useEffect(() => {
    if (isIOSWebKit() || isFlat(loadDeckSettings().eq)) return;
    const onGesture = () => {
      remove();
      attach();
    };
    const remove = () => {
      for (const t of GESTURES) document.removeEventListener(t, onGesture, true);
    };
    for (const t of GESTURES) document.addEventListener(t, onGesture, true);
    return remove;
  }, [attach]);

  return { open, toggle, close };
}
