import type { PlayerAdapter, PlayerAdapterState, PlayerError, PlayerLoadMeta } from '@forge/sdk';
import { logger } from '../utils/logger.ts';

/**
 * `PlayerAdapter` implementation backed by a single `HTMLAudioElement`.
 * Owns the element lifecycle, all DOM event wiring, and crossfade support.
 * Consumed by `PlayerProvider` in `@forge/sdk-react`.
 */
export class WebPlayerAdapter implements PlayerAdapter {
  private readonly audio: HTMLAudioElement;
  private readonly stateHandlers = new Set<(s: PlayerAdapterState) => void>();
  private readonly endedHandlers = new Set<() => void>();
  private readonly errorHandlers = new Set<(err: PlayerError) => void>();
  private crossfadeSecondary: HTMLAudioElement | null = null;
  private crossfadeRaf: number | null = null;
  /** The user's volume. During a crossfade the element's own volume is ramping. */
  private targetVolume: number;
  private buffering = false;
  private destroyed = false;

  constructor(audioElement?: HTMLAudioElement) {
    this.audio = audioElement ?? new Audio();
    this.targetVolume = this.audio.volume;
    this.wireEvents();
  }

  private wireEvents(): void {
    const a = this.audio;
    a.addEventListener('timeupdate', this.emitState);
    a.addEventListener('durationchange', this.emitState);
    a.addEventListener('play', this.emitState);
    a.addEventListener('pause', this.emitState);
    a.addEventListener('volumechange', this.onVolumeChange);
    a.addEventListener('seeked', this.emitState);
    a.addEventListener('waiting', this.onWaiting);
    a.addEventListener('playing', this.onPlaying);
    a.addEventListener('canplay', this.onPlaying);
    a.addEventListener('ended', this.onEndedInternal);
    a.addEventListener('error', this.onMediaError);
  }

  private unwireEvents(): void {
    const a = this.audio;
    a.removeEventListener('timeupdate', this.emitState);
    a.removeEventListener('durationchange', this.emitState);
    a.removeEventListener('play', this.emitState);
    a.removeEventListener('pause', this.emitState);
    a.removeEventListener('volumechange', this.onVolumeChange);
    a.removeEventListener('seeked', this.emitState);
    a.removeEventListener('waiting', this.onWaiting);
    a.removeEventListener('playing', this.onPlaying);
    a.removeEventListener('canplay', this.onPlaying);
    a.removeEventListener('ended', this.onEndedInternal);
    a.removeEventListener('error', this.onMediaError);
  }

  // A running crossfade changes the element volume every frame; the user's
  // volume hasn't changed, so don't re-render the app 60 times a second.
  private readonly onVolumeChange = (): void => {
    if (this.crossfadeRaf === null) this.emitState();
  };

  private readonly onWaiting = (): void => {
    this.buffering = true;
    this.emitState();
  };

  private readonly onPlaying = (): void => {
    if (!this.buffering) return;
    this.buffering = false;
    this.emitState();
  };

  private readonly emitState = (): void => {
    const state = this.getState();
    this.stateHandlers.forEach((h) => h(state));
  };

  private readonly onEndedInternal = (): void => {
    this.buffering = false;
    this.emitState();
    this.endedHandlers.forEach((h) => h());
  };

  private readonly onMediaError = (): void => {
    this.buffering = false;
    this.emitState();
    const err = this.audio.error;
    // MEDIA_ERR_ABORTED (1) is our own load()/pause() race — benign, don't surface.
    if (!err || err.code === MediaError.MEDIA_ERR_ABORTED) return;
    // Recoverable = NETWORK (2) or SRC_NOT_SUPPORTED (4). Empirically a 401 on the
    // stream (expired token-in-query) surfaces as SRC_NOT_SUPPORTED (4), not
    // NETWORK — the 401 body isn't decodable media — so 4 must be treated as
    // recoverable for token recovery to fire at all. The provider's one-shot guard
    // means a genuinely unsupported codec costs exactly one retry before the error
    // is surfaced. DECODE (3) is left fatal (reload won't help a corrupt frame).
    const recoverable =
      err.code === MediaError.MEDIA_ERR_NETWORK ||
      err.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED;
    logger.warn('media', 'Audio playback error', {
      code: err.code,
      message: err.message,
      recoverable,
    });
    this.errorHandlers.forEach((h) => h({ recoverable, message: err.message }));
  };

  load(streamUrl: string, _track?: PlayerLoadMeta): void {
    this.cancelCrossfade();
    this.buffering = true; // until the new source can play
    this.audio.src = streamUrl;
    this.audio.load();
  }

  play(): Promise<void> {
    return this.audio.play().catch((e) => {
      logger.warn('media', 'Play failed', e);
    });
  }

  pause(): void {
    // Pausing mid-fade must silence the outgoing track too, not leave it playing.
    this.cancelCrossfade();
    this.buffering = false;
    this.audio.pause();
  }

  seekTo(seconds: number): void {
    if (!isFinite(seconds)) return;
    if (!this.audio.duration) return;
    this.audio.currentTime = Math.max(0, Math.min(seconds, this.audio.duration));
  }

  setVolume(volume: number): void {
    this.targetVolume = Math.max(0, Math.min(1, volume));
    if (this.crossfadeRaf === null) {
      this.audio.volume = this.targetVolume;
    } else {
      this.emitState(); // the running fade picks up the new target on its next frame
    }
  }

  setMuted(muted: boolean): void {
    this.audio.muted = muted;
    if (this.crossfadeSecondary) this.crossfadeSecondary.muted = muted;
  }

  /** Stop a fade in progress: drop the outgoing track, restore full volume. */
  private cancelCrossfade(): void {
    if (this.crossfadeRaf !== null) {
      cancelAnimationFrame(this.crossfadeRaf);
      this.crossfadeRaf = null;
    }
    if (this.crossfadeSecondary) {
      this.crossfadeSecondary.pause();
      this.crossfadeSecondary.removeAttribute('src');
      this.crossfadeSecondary = null;
    }
    if (!this.destroyed && this.audio.volume !== this.targetVolume) {
      this.audio.volume = this.targetVolume;
    }
  }

  startCrossfade(nextUrl: string, durationSec: number, _track?: PlayerLoadMeta): void {
    this.cancelCrossfade();
    const primary = this.audio;
    if (!(durationSec > 0) || primary.paused || !primary.src) {
      this.load(nextUrl);
      void this.play();
      return;
    }

    // The outgoing track carries on in a second element from the same spot
    // while the primary element (the one the UI, the Forge Deck and events follow)
    // switches to the next track and fades in.
    const secondary = new Audio();
    secondary.preload = 'auto';
    secondary.src = primary.src;
    secondary.currentTime = primary.currentTime;
    secondary.volume = this.targetVolume;
    secondary.muted = primary.muted;
    secondary.play().catch(() => {});
    this.crossfadeSecondary = secondary;

    this.buffering = true;
    primary.src = nextUrl;
    primary.load();
    primary.volume = 0;
    primary.play().catch((e) => {
      logger.warn('media', 'Crossfade play failed', e);
    });

    const startTime = performance.now();
    const durationMs = durationSec * 1000;

    const fade = (now: number) => {
      if (this.destroyed || this.crossfadeSecondary !== secondary) return;
      // A frame's timestamp is when the frame began, which can be a little
      // before startTime. Clamp, or the volume goes negative and the browser
      // throws, which stops the fade with the new track left silent.
      const progress = Math.min(Math.max((now - startTime) / durationMs, 0), 1);
      const target = this.targetVolume;
      secondary.volume = target * (1 - progress);
      primary.volume = target * progress;
      if (progress < 1) {
        this.crossfadeRaf = requestAnimationFrame(fade);
      } else {
        this.crossfadeRaf = null;
        this.cancelCrossfade();
      }
    };

    this.crossfadeRaf = requestAnimationFrame(fade);
  }

  getState(): PlayerAdapterState {
    return {
      isPlaying: !this.audio.paused,
      currentTime: this.audio.currentTime,
      duration: Number.isFinite(this.audio.duration) ? this.audio.duration : 0,
      // Report the user's volume, not the value a running crossfade is ramping.
      volume: this.targetVolume,
      isMuted: this.audio.muted,
      isBuffering: this.buffering && !this.audio.paused,
    };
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

  // Web has no native lock-screen / notification controls; remote callbacks are no-ops.
  onRemoteNext(_cb: () => void): () => void {
    return () => {};
  }

  onRemotePrev(_cb: () => void): () => void {
    return () => {};
  }

  getNativeElement(): HTMLAudioElement {
    return this.audio;
  }

  destroy(): void {
    this.cancelCrossfade();
    this.destroyed = true;
    this.unwireEvents();
    this.audio.pause();
    this.audio.src = '';
    this.stateHandlers.clear();
    this.endedHandlers.clear();
    this.errorHandlers.clear();
  }
}
