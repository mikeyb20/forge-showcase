import type { Track } from '../types/media.ts';

export interface PlayerAdapterState {
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  isMuted: boolean;
  /**
   * True while playback is wanted but stalled waiting for data (initial load,
   * seek into an unbuffered range, slow network). Optional for older adapters;
   * treat a missing value as `false`.
   */
  isBuffering?: boolean;
}

export type PlayerLoadMeta = Pick<
  Track,
  'fileId' | 'title' | 'artist' | 'album' | 'coverArtUrl' | 'durationSeconds'
>;

/**
 * A playback failure surfaced by the adapter.
 *
 * `recoverable` is true for transient network/source failures — most importantly
 * an expired token-in-query on a mid-stream Range request — where reloading the
 * same track with a freshly re-tokenised stream URL and resuming at the saved
 * position is likely to succeed. It is false for fatal errors (unsupported codec /
 * decode failure) where a reload would just fail again.
 */
export interface PlayerError {
  recoverable: boolean;
  message?: string;
}

/**
 * Platform-neutral audio playback abstraction.
 *
 * Implementations:
 *   - `WebPlayerAdapter` (in `frontend/src/adapters/`) — wraps `HTMLAudioElement`.
 *   - `ExpoAudioPlayerAdapter` (in `mobile/src/audio/`) — wraps `expo-audio`.
 *
 * The SDK does not import this implementation directly; consumers pass an
 * instance into `PlayerProvider` from `@forge/sdk-react`.
 */
export interface PlayerAdapter {
  /**
   * Load `streamUrl` into the underlying player. Optional `track` metadata
   * lets mobile populate the lock-screen widget (title/artist/cover).
   * Web implementations may ignore `track`.
   */
  load(streamUrl: string, track?: PlayerLoadMeta): void;
  play(): Promise<void>;
  pause(): void;
  seekTo(seconds: number): void;
  /** Clamp 0..1. */
  setVolume(volume: number): void;
  setMuted(muted: boolean): void;
  /**
   * Crossfade from the currently loaded track to `nextUrl` over `durationSec`.
   * `track` carries the same lock-screen metadata as `load()`.
   * If the platform doesn't support crossfade, fall back to `load(nextUrl, track) + play()`.
   * A later `load()` or `pause()` cancels a fade in progress.
   */
  startCrossfade(nextUrl: string, durationSec: number, track?: PlayerLoadMeta): void;
  /**
   * False when `startCrossfade` can only cut (load + play). The provider then
   * never starts the next track early, so the end of a song isn't cut off.
   * Omitted means true.
   */
  readonly supportsCrossfade?: boolean;
  getState(): PlayerAdapterState;
  /** Returns an unsubscribe function. */
  onStateChange(cb: (state: PlayerAdapterState) => void): () => void;
  /** Fires when the current track finishes naturally (not on pause/stop). */
  onEnded(cb: () => void): () => void;
  /**
   * Fires when playback fails (e.g. a media/network error mid-stream — often an
   * expired token-in-query on a Range request). The provider may retry a
   * `recoverable` error once with a freshly re-tokenised stream URL, resuming at
   * the last position. Returns an unsubscribe function.
   */
  onError(cb: (err: PlayerError) => void): () => void;
  /**
   * Fires when the user taps the OS lock-screen / notification "Next" button.
   * Web and the expo-audio mobile adapter have no native next/prev remote
   * controls and return a no-op unsubscribe; in-app Next is driven by the queue.
   */
  onRemoteNext(cb: () => void): () => void;
  /**
   * Fires when the user taps the OS lock-screen / notification "Previous" button.
   * Web and the expo-audio mobile adapter have no native next/prev remote
   * controls and return a no-op unsubscribe; in-app Previous is driven by the queue.
   */
  onRemotePrev(cb: () => void): () => void;
  /**
   * Escape hatch for platform-native integrations (e.g. the Forge Deck's Web Audio tap on web).
   * Web returns `HTMLAudioElement`; mobile returns `null`. Consumers that need
   * the real type cast defensively.
   */
  getNativeElement(): unknown;
  destroy(): void;
}
