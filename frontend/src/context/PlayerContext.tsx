import { createContext, useContext, useEffect, useMemo, useRef } from 'react';
import type { ReactNode } from 'react';
import type { RepeatMode } from '@forge/sdk';
import {
  PlayerProvider as SdkPlayerProvider,
  usePlayer as sdkUsePlayer,
  type PlayerContextValue as SdkPlayerContextValue,
  type PlayerPersistence,
} from '@forge/sdk-react';
import { WebPlayerAdapter } from '../adapters/WebPlayerAdapter.ts';
import { useLocalStorage } from '../hooks/useLocalStorage.ts';
import { isSliderKey, isTypingTarget } from '../utils/keyboard.ts';

export interface PlayerContextValue extends SdkPlayerContextValue {
  audioRef: React.RefObject<HTMLAudioElement>;
}

// eslint-disable-next-line react-refresh/only-export-components
export const PlayerContext = createContext<PlayerContextValue | null>(null);

const AudioRefContext = createContext<React.RefObject<HTMLAudioElement> | null>(null);

function KeyboardShortcuts() {
  const player = sdkUsePlayer();
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // Leave browser/OS shortcuts alone (Ctrl+R, Cmd+S, ...).
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      // Text fields keep every key. A focused slider keeps its arrows (seek and
      // volume would otherwise move twice) but, like the deck keys, Space, S and R
      // still work there: see utils/keyboard.ts.
      if (isTypingTarget(e.target) || isSliderKey(e)) return;
      // Space on a focused button (or checkbox, radio...) already activates it;
      // handling it here too made a just-clicked Play button toggle twice (no-op).
      if (
        e.key === ' ' &&
        e.target instanceof Element &&
        e.target.closest('button, a, [role="button"], input:not([type="range"])')
      ) {
        return;
      }
      if (!player.currentTrack) return;

      switch (e.key) {
        case ' ':
          e.preventDefault();
          player.togglePlay();
          break;
        case 'ArrowLeft':
          e.preventDefault();
          player.seekTo(player.currentTime - 10);
          break;
        case 'ArrowRight':
          e.preventDefault();
          player.seekTo(player.currentTime + 10);
          break;
        case 'ArrowUp':
          e.preventDefault();
          player.setVolume(player.volume + 0.1);
          break;
        case 'ArrowDown':
          e.preventDefault();
          player.setVolume(player.volume - 0.1);
          break;
        case 's':
        case 'S':
          player.toggleShuffle();
          break;
        case 'r':
        case 'R':
          player.cycleRepeat();
          break;
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [player]);
  return null;
}

// Merged frontend context: sdk value + audioRef.
function MergedPlayerContext({ children }: { children: ReactNode }) {
  const sdk = sdkUsePlayer();
  const audioRef = useContext(AudioRefContext);
  if (!audioRef) throw new Error('AudioRefContext missing');
  const value = useMemo<PlayerContextValue>(() => ({ ...sdk, audioRef }), [sdk, audioRef]);
  return <PlayerContext value={value}>{children}</PlayerContext>;
}

export function PlayerProvider({ children }: { children: ReactNode }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  if (!audioRef.current) {
    audioRef.current = new Audio();
  }

  const adapterRef = useRef<WebPlayerAdapter | null>(null);
  if (!adapterRef.current) {
    adapterRef.current = new WebPlayerAdapter(audioRef.current);
  }

  // Persisted playback preferences (web-only: localStorage).
  const [shuffle, setShuffleLS] = useLocalStorage('forge_player_shuffle', false);
  const [repeat, setRepeatLS] = useLocalStorage<RepeatMode>('forge_player_repeat', 'off');
  const [crossfade, setCrossfadeLS] = useLocalStorage('forge_player_crossfade', 0);
  const [volume, setVolumeLS] = useLocalStorage('forge_player_volume', 0.8);
  const [muted, setMutedLS] = useLocalStorage('forge_player_muted', false);

  // Sync adapter volume/muted on mount from persisted values.
  useEffect(() => {
    adapterRef.current?.setVolume(volume);
    adapterRef.current?.setMuted(muted);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const persistence = useMemo<PlayerPersistence>(
    () => ({
      getShuffle: () => shuffle,
      setShuffle: (v: boolean) => setShuffleLS(v),
      getRepeat: () => repeat,
      setRepeat: (m: RepeatMode) => setRepeatLS(m),
      getCrossfade: () => crossfade,
      setCrossfade: (s: number) => setCrossfadeLS(s),
      getVolume: () => volume,
      setVolume: (v: number) => setVolumeLS(v),
      getMuted: () => muted,
      setMuted: (m: boolean) => setMutedLS(m),
    }),
    [
      shuffle,
      repeat,
      crossfade,
      volume,
      muted,
      setShuffleLS,
      setRepeatLS,
      setCrossfadeLS,
      setVolumeLS,
      setMutedLS,
    ],
  );

  const audioRefValue = audioRef as React.RefObject<HTMLAudioElement>;

  return (
    <SdkPlayerProvider adapter={adapterRef.current} persistence={persistence}>
      <AudioRefContext value={audioRefValue}>
        <KeyboardShortcuts />
        <MergedPlayerContext>{children}</MergedPlayerContext>
      </AudioRefContext>
    </SdkPlayerProvider>
  );
}
