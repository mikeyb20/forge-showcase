import {
  createAudioPlayer,
  setAudioModeAsync,
  type AudioMetadata,
  type AudioPlayer,
  type AudioStatus,
} from 'expo-audio';
import type { EventSubscription } from 'expo-modules-core';
import type {
  PlayerAdapter,
  PlayerAdapterState,
  PlayerError,
  PlayerLoadMeta,
} from '@forge/sdk';

const DEFAULT_STATE: PlayerAdapterState = {
  isPlaying: false,
  currentTime: 0,
  duration: 0,
  volume: 1,
  isMuted: false,
};

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function toAudioMetadata(track?: PlayerLoadMeta): AudioMetadata | undefined {
  if (!track) return undefined;
  const meta: AudioMetadata = {
    title: track.title ?? (track.fileId !== undefined ? `Track ${track.fileId}` : 'Track'),
  };
  if (track.artist) meta.artist = track.artist;
  if (track.album) meta.albumTitle = track.album;
  if (track.coverArtUrl) meta.artworkUrl = track.coverArtUrl;
  return meta;
}

/**
 * `PlayerAdapter` implementation backed by `expo-audio` (Expo SDK 54's
 * first-party, New-Architecture-native audio module).
 *
 * Replaces the former `react-native-track-player` adapter, which is a legacy
 * bridge module incompatible with RN 0.81 + New Architecture.
 *
 * Owns a single `AudioPlayer` for the app's lifetime, mirrors playback/progress
 * into `PlayerAdapterState`, and drives the Android/iOS lock-screen "now playing"
 * widget via `setActiveForLockScreen`.
 *
 * Note: expo-audio's lock-screen API exposes seek forward/back buttons only —
 * there are no remote next/previous track buttons or events. `onRemoteNext` /
 * `onRemotePrev` are therefore inert; in-app Next/Previous (driven by
 * `PlayerProvider`'s queue) are unaffected.
 *
 * Used as a module-scope singleton in `App.tsx` so the native player and audio
 * session are created once per process.
 */
export class ExpoAudioPlayerAdapter implements PlayerAdapter {
  private state: PlayerAdapterState = { ...DEFAULT_STATE };
  private readonly stateHandlers = new Set<(s: PlayerAdapterState) => void>();
  private readonly endedHandlers = new Set<() => void>();
  private readonly errorHandlers = new Set<(err: PlayerError) => void>();
  private readonly player: AudioPlayer;
  private statusSub: EventSubscription | null = null;
  private pendingMeta: AudioMetadata | undefined;
  private lockScreenActive = false;
  private erroredEpisode = false;
  // expo-audio reports didJustFinish on every status update while the player
  // sits in STATE_ENDED (every 250 ms), not just once. Without this latch two
  // updates can land before the next track's replace() takes effect, and the
  // provider advances twice, skipping a track. Cleared once the player leaves
  // the ended state (new source loaded, or a seek back for repeat-one).
  private endedLatched = false;
  // play() was called and pause() hasn't been since; lets an unloaded source
  // report as buffering instead of looking stopped.
  private wantsPlay = false;
  private destroyed = false;

  constructor() {
    // Background playback + exclusive focus so the lock-screen widget binds to
    // this player (interruptionMode 'doNotMix' is required for lock-screen).
    void setAudioModeAsync({
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: 'doNotMix',
    }).catch(() => {
      // Non-fatal: audio still plays in the foreground without a session config.
    });

    this.player = createAudioPlayer(null, { updateInterval: 250 });
    this.statusSub = this.player.addListener('playbackStatusUpdate', (status: AudioStatus) => {
      this.state = {
        ...this.state,
        isPlaying: status.playing,
        currentTime: status.currentTime,
        duration: Number.isFinite(status.duration) ? status.duration : 0,
        isBuffering: status.isBuffering || (!status.isLoaded && this.wantsPlay),
      };
      this.emit();
      if (!status.didJustFinish) {
        this.endedLatched = false;
      } else if (!this.endedLatched) {
        this.endedLatched = true;
        this.endedHandlers.forEach((h) => h());
      }
      this.detectError(status);
    });
  }

  /**
   * expo-audio surfaces no boolean error flag — only the `playbackState` /
   * `reasonForWaitingToPlay` strings. We treat an explicit "error"/"failed"
   * playback state as a recoverable failure (most often an expired token-in-query
   * on the source fetch), emitting once per error episode and re-arming once
   * playback resumes. Conservative on purpose to avoid false positives from normal
   * buffering. NOTE: confirm the exact strings on-device against a forced token
   * expiry and tune if needed.
   */
  private detectError(status: AudioStatus): void {
    const raw = `${status.playbackState ?? ''} ${status.reasonForWaitingToPlay ?? ''}`;
    const signal = raw.toLowerCase();
    const isError = signal.includes('error') || signal.includes('failed');
    if (isError && !this.erroredEpisode) {
      this.erroredEpisode = true;
      this.errorHandlers.forEach((h) => h({ recoverable: true, message: signal.trim() }));
    } else if (!isError && status.playing) {
      this.erroredEpisode = false;
    }
  }

  load(streamUrl: string, track?: PlayerLoadMeta): void {
    if (this.destroyed) return;
    this.pendingMeta = toAudioMetadata(track);
    // A new source starts a new error episode: a failure on this track must be
    // reported even if the previous track failed and never recovered.
    this.erroredEpisode = false;
    this.player.replace({ uri: streamUrl });
    // Refresh the lock-screen metadata for the new track if it's already active.
    if (this.lockScreenActive && this.pendingMeta) {
      this.player.updateLockScreenMetadata(this.pendingMeta);
    }
  }

  async play(): Promise<void> {
    if (this.destroyed) return;
    this.wantsPlay = true;
    // A finished track ignores play() until it's sought back (P1: Play on an ended last
    // track did nothing). The web player restarts by itself; do the same here.
    if (this.endedLatched) await this.player.seekTo(0);
    this.player.play();
    // Bind the lock-screen "now playing" widget once playback has started
    // (required on Android for sustained background playback past ~3 min).
    if (!this.lockScreenActive) {
      this.player.setActiveForLockScreen(true, this.pendingMeta, {
        showSeekForward: true,
        showSeekBackward: true,
      });
      this.lockScreenActive = true;
    }
  }

  pause(): void {
    if (this.destroyed) return;
    this.wantsPlay = false;
    this.player.pause();
  }

  seekTo(seconds: number): void {
    if (this.destroyed || !isFinite(seconds)) return;
    void this.player.seekTo(Math.max(0, seconds));
  }

  setVolume(volume: number): void {
    const v = clamp01(volume);
    this.state = { ...this.state, volume: v };
    this.emit();
    // Apply even while muted (mute is a separate flag), so unmuting comes back
    // at the volume the user last chose rather than the pre-mute one.
    if (!this.destroyed) this.player.volume = v;
  }

  setMuted(muted: boolean): void {
    this.state = { ...this.state, isMuted: muted };
    this.emit();
    if (!this.destroyed) this.player.muted = muted;
  }

  // expo-audio can't play two sources at once, so the provider must not start
  // the next track early (that would just cut the last seconds of this one).
  readonly supportsCrossfade = false;

  // expo-audio has no native crossfade — fall back to load + play, keeping the
  // track metadata so the lock screen shows the new song, not the old one.
  startCrossfade(nextUrl: string, _durationSec: number, track?: PlayerLoadMeta): void {
    this.load(nextUrl, track);
    void this.play();
  }

  getState(): PlayerAdapterState {
    return { ...this.state };
  }

  onStateChange(cb: (state: PlayerAdapterState) => void): () => void {
    this.stateHandlers.add(cb);
    return () => {
      this.stateHandlers.delete(cb);
    };
  }

  onEnded(cb: () => void): () => void {
    this.endedHandlers.add(cb);
    return () => {
      this.endedHandlers.delete(cb);
    };
  }

  onError(cb: (err: PlayerError) => void): () => void {
    this.errorHandlers.add(cb);
    return () => {
      this.errorHandlers.delete(cb);
    };
  }

  // expo-audio surfaces no lock-screen next/prev controls — inert by design.
  onRemoteNext(_cb: () => void): () => void {
    return () => {};
  }

  onRemotePrev(_cb: () => void): () => void {
    return () => {};
  }

  getNativeElement(): null {
    return null;
  }

  destroy(): void {
    this.destroyed = true;
    this.statusSub?.remove();
    this.statusSub = null;
    this.stateHandlers.clear();
    this.endedHandlers.clear();
    this.errorHandlers.clear();
    if (this.lockScreenActive) {
      this.player.clearLockScreenControls();
      this.lockScreenActive = false;
    }
    this.player.remove();
  }

  private emit(): void {
    const snap = this.getState();
    this.stateHandlers.forEach((h) => h(snap));
  }
}
