import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import type {
  FileRecord,
  PlayerAdapter,
  PlayerAdapterState,
  RepeatMode,
  Track,
} from '@forge/sdk';
import {
  adjustQueueIndex,
  insertIntoOrder,
  isAudioFile,
  mediaApi,
  moveItem,
  nextTrack as nextTrackIndex,
  prevTrack as prevTrackIndex,
  remapOrderForMove,
  shouldStartCrossfade,
  shuffle as shuffleIndices,
} from '@forge/sdk';

export interface PlayerPersistence {
  getShuffle(): boolean;
  setShuffle(v: boolean): void;
  getRepeat(): RepeatMode;
  setRepeat(m: RepeatMode): void;
  getCrossfade(): number;
  setCrossfade(s: number): void;
  getVolume?(): number;
  setVolume?(v: number): void;
  getMuted?(): boolean;
  setMuted?(m: boolean): void;
}

export interface PlayerContextValue {
  currentTrack: Track | null;
  queue: Track[];
  queueIndex: number;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  isMuted: boolean;
  /** True while playback is stalled waiting for data (loading, seeking, slow network). */
  isBuffering: boolean;
  playTrack: (track: Track, trackQueue?: Track[]) => void;
  playFiles: (files: FileRecord[], startIndex: number) => Promise<void>;
  /** Jump to `index` within the current queue without rebuilding it (keeps shuffle order). */
  playQueueIndex: (index: number) => void;
  nextTrack: () => void;
  prevTrack: () => void;
  togglePlay: () => void;
  seekTo: (time: number) => void;
  setVolume: (v: number) => void;
  toggleMute: () => void;
  insertNext: (track: Track) => void;
  appendToQueue: (track: Track) => void;
  reorderQueue: (fromIndex: number, toIndex: number) => void;
  isShuffled: boolean;
  toggleShuffle: () => void;
  repeatMode: RepeatMode;
  cycleRepeat: () => void;
  crossfadeDuration: number;
  setCrossfadeDuration: (d: number) => void;
  /** Non-fatal playback error message (e.g. a failed mid-stream token recovery), or null. */
  playbackError: string | null;
  /** Escape hatch — return the adapter's native element (web: HTMLAudioElement, mobile: null). */
  nativeElement: unknown;
}

/** Longest crossfade the provider accepts, in seconds. */
export const MAX_CROSSFADE_SECONDS = 12;

function clampCrossfade(d: number): number {
  return Number.isFinite(d) ? Math.max(0, Math.min(MAX_CROSSFADE_SECONDS, d)) : 0;
}

/** Concurrent metadata requests when enriching a folder queue in `playFiles`. */
const METADATA_CONCURRENCY = 6;

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

export interface PlayerProviderProps {
  adapter: PlayerAdapter;
  persistence?: PlayerPersistence;
  children: ReactNode;
}

// eslint-disable-next-line react-refresh/only-export-components
export const PlayerContext = createContext<PlayerContextValue | null>(null);

type LoadMode = 'cut' | 'crossfade';

export function PlayerProvider({ adapter, persistence, children }: PlayerProviderProps) {
  const [adapterState, setAdapterState] = useState<PlayerAdapterState>(() => adapter.getState());
  const [currentTrack, setCurrentTrackState] = useState<Track | null>(null);
  const [queue, setQueueState] = useState<Track[]>([]);
  const [queueIndex, setQueueIndexState] = useState(0);

  const [isShuffled, setIsShuffledState] = useState<boolean>(() => persistence?.getShuffle() ?? false);
  const [repeatMode, setRepeatModeState] = useState<RepeatMode>(() => persistence?.getRepeat() ?? 'off');
  const [crossfadeDuration, setCrossfadeDurationState] = useState<number>(() =>
    clampCrossfade(persistence?.getCrossfade() ?? 0),
  );

  // Non-fatal playback error surfaced to the UI. Cleared on the next successful
  // play / track change; togglePlay() retries the current track while it is set.
  const [playbackError, setPlaybackErrorState] = useState<string | null>(null);

  // ── Refs ──────────────────────────────────────────────────────────────────
  // Every adapter callback (ended, error, state ticks) and every action reads
  // the queue through these refs, which the setters below update synchronously.
  // That keeps two fast clicks, or an `ended` that fires between renders, from
  // acting on a stale queue or index.
  const queueRef = useRef<Track[]>([]);
  const queueIndexRef = useRef(0);
  const currentTrackRef = useRef<Track | null>(null);
  const isShuffledRef = useRef(isShuffled);
  const repeatModeRef = useRef(repeatMode);
  const crossfadeRef = useRef(crossfadeDuration);
  const playbackErrorRef = useRef<string | null>(null);
  // Shuffle order: permutation of queue indices, and our position in it.
  const shuffleOrderRef = useRef<number[]>([]);
  const shufflePosRef = useRef(0);
  // Bumped on every load. An async load whose number is no longer current was
  // superseded (the user skipped again while its stream URL resolved) and bails.
  const loadSeqRef = useRef(0);
  // Number of the `startPlayback` call still resolving its stream URL, or null.
  // While set, `currentTrackRef` still holds the outgoing track, so an error from
  // it must not trigger recovery (that would reload the track the user left).
  const loadInFlightRef = useRef<number | null>(null);
  // Bumped whenever a brand-new queue is installed, so playFiles' late metadata
  // enrichment never lands on a queue the user has since replaced.
  const queueGenRef = useRef(0);
  // Set once the automatic crossfade into the next track has fired for the
  // current load, so later ticks of the outgoing track don't fire it again.
  const autoAdvanceFiredRef = useRef(false);
  // True from the automatic crossfade firing until its load has resolved. If the
  // outgoing track ends in that window (a slow stream-URL fetch), `ended` must
  // not advance again, or the incoming track would be skipped.
  const crossfadeLoadPendingRef = useRef(false);

  // Mid-stream token-recovery guard. Tracks the one in-flight recovery per error
  // episode so a persistently-failing source can't loop. Re-armed once playback
  // genuinely advances past the failure point (see the onStateChange effect).
  const recoveryRef = useRef<{ fileId: number; position: number; attempted: boolean } | null>(null);
  // Position to re-seek to once the freshly-reloaded source reports a duration.
  const pendingResumeRef = useRef<number | null>(null);

  const setCurrentTrack = useCallback((t: Track | null) => {
    currentTrackRef.current = t;
    setCurrentTrackState(t);
  }, []);

  const setPlaybackError = useCallback((msg: string | null) => {
    playbackErrorRef.current = msg;
    setPlaybackErrorState(msg);
  }, []);

  const commitQueue = useCallback((q: Track[], idx: number) => {
    queueRef.current = q;
    queueIndexRef.current = idx;
    setQueueState(q);
    setQueueIndexState(idx);
  }, []);

  const commitIndex = useCallback((idx: number) => {
    queueIndexRef.current = idx;
    setQueueIndexState(idx);
  }, []);

  const resetShuffleOrder = useCallback((length: number, keepIndex: number) => {
    shuffleOrderRef.current = isShuffledRef.current
      ? shuffleIndices(length, { keepIndex })
      : [];
    shufflePosRef.current = 0;
  }, []);

  /**
   * Load and start `track`. `mode: 'crossfade'` fades from the current track
   * when crossfade is on and something is playing; otherwise it is a clean cut.
   * `resumeAt` re-seeks once the new source has a duration (error retry).
   */
  const startPlayback = useCallback(
    async (track: Track, mode: LoadMode = 'cut', resumeAt: number | null = null): Promise<void> => {
      const seq = ++loadSeqRef.current;
      loadInFlightRef.current = seq;
      recoveryRef.current = null;
      pendingResumeRef.current = null;
      setPlaybackError(null);

      let freshUrl = track.streamUrl;
      try {
        freshUrl = await mediaApi.getStreamUrl(track.fileId);
      } catch {
        // SDK not configured (e.g. in tests) → fall back to the URL on the track.
      }
      if (loadInFlightRef.current === seq) loadInFlightRef.current = null;
      if (mode === 'crossfade') crossfadeLoadPendingRef.current = false;
      if (seq !== loadSeqRef.current) return; // superseded by a newer load

      // Publish the track once, with the fresh (re-tokenised) URL, so consumers
      // that read track.streamUrl (cover art, media session) load it a single time.
      // Tags merged into the queue while the URL was being fetched win over the
      // (possibly bare) track this load started with.
      const live = queueRef.current[queueIndexRef.current];
      const latest = live?.fileId === track.fileId ? live : track;
      const playable = freshUrl === latest.streamUrl ? latest : { ...latest, streamUrl: freshUrl };
      setCurrentTrack(playable);
      autoAdvanceFiredRef.current = false;

      const fade = crossfadeRef.current;
      if (mode === 'crossfade' && fade > 0 && adapter.getState().isPlaying) {
        adapter.startCrossfade(freshUrl, fade, playable);
        return;
      }
      adapter.load(freshUrl, playable);
      if (resumeAt !== null && resumeAt > 0) pendingResumeRef.current = resumeAt;
      await adapter.play();
    },
    [adapter, setCurrentTrack, setPlaybackError],
  );

  /**
   * The queue index `direction` steps away from the current one, honouring
   * shuffle and repeat. With `commit`, advances the shuffle position too.
   */
  const pickIndex = useCallback((direction: 1 | -1, commit: boolean): number | null => {
    const q = queueRef.current;
    if (q.length === 0) return null;
    // Manual next/prev and auto-advance treat repeat-one like repeat-off; the
    // single-track loop is handled in the ended handler.
    const repeat = repeatModeRef.current === 'all' ? 'all' : 'off';
    if (isShuffledRef.current && shuffleOrderRef.current.length === q.length) {
      const order = shuffleOrderRef.current;
      const pos = shufflePosRef.current;
      const nextPos =
        direction === 1 ? nextTrackIndex(pos, order.length, repeat) : prevTrackIndex(pos, order.length, repeat);
      if (nextPos === null) return null;
      if (commit) shufflePosRef.current = nextPos;
      return order[nextPos] ?? null;
    }
    const idx = queueIndexRef.current;
    return direction === 1 ? nextTrackIndex(idx, q.length, repeat) : prevTrackIndex(idx, q.length, repeat);
  }, []);

  const advance = useCallback(
    (direction: 1 | -1, mode: LoadMode): boolean => {
      const idx = pickIndex(direction, true);
      if (idx === null) return false;
      const track = queueRef.current[idx];
      if (!track) return false;
      commitIndex(idx);
      void startPlayback(track, mode);
      return true;
    },
    [pickIndex, commitIndex, startPlayback],
  );

  // ── Adapter subscriptions (one set per adapter; all state read via refs) ──

  useEffect(() => {
    const unsubState = adapter.onStateChange((s) => {
      setAdapterState(s);
      // Apply a deferred resume-seek once the reloaded source has a duration
      // (seekTo is a no-op while duration is 0).
      if (pendingResumeRef.current !== null && s.duration > 0) {
        const target = pendingResumeRef.current;
        pendingResumeRef.current = null;
        adapter.seekTo(target);
      }
      // Re-arm the recovery guard once playback genuinely advances past the last
      // failure point, so a later, unrelated error on the same track can recover.
      const guard = recoveryRef.current;
      if (guard && s.isPlaying && s.currentTime > guard.position + 1) {
        recoveryRef.current = null;
        setPlaybackError(null);
      }
      // Automatic crossfade: start the next track `crossfade` seconds before
      // this one ends. Without crossfade, `ended` drives the advance instead.
      if (
        !autoAdvanceFiredRef.current &&
        adapter.supportsCrossfade !== false &&
        repeatModeRef.current !== 'one' &&
        shouldStartCrossfade(s, crossfadeRef.current) &&
        pickIndex(1, false) !== null
      ) {
        autoAdvanceFiredRef.current = true;
        crossfadeLoadPendingRef.current = true;
        advance(1, 'crossfade');
      }
    });
    setAdapterState(adapter.getState());
    return () => unsubState();
  }, [adapter, advance, pickIndex, setPlaybackError]);

  useEffect(() => {
    const unsubEnded = adapter.onEnded(() => {
      // The crossfade already advanced; its load will start the next track.
      if (crossfadeLoadPendingRef.current) return;
      if (repeatModeRef.current === 'one') {
        adapter.seekTo(0);
        void adapter.play();
        return;
      }
      advance(1, 'cut');
    });
    return () => unsubEnded();
  }, [adapter, advance]);

  // ── Actions ───────────────────────────────────────────────────────────────

  const playTrack = useCallback(
    (track: Track, trackQueue?: Track[]) => {
      let q = trackQueue ?? [track];
      // Prefer the exact object (a playlist can hold the same file twice).
      let idx = q.indexOf(track);
      if (idx < 0) idx = q.findIndex((t) => t.fileId === track.fileId);
      if (idx < 0) {
        q = [track, ...q];
        idx = 0;
      }
      queueGenRef.current++;
      commitQueue(q, idx);
      resetShuffleOrder(q.length, idx);
      void startPlayback(q[idx]!);
    },
    [commitQueue, resetShuffleOrder, startPlayback],
  );

  // Merge tags into the live queue by file id, keeping any edits made while
  // the requests were in flight and each entry's own stream URL.
  const mergeTrackTags = useCallback(
    (enriched: Track[]) => {
      const byId = new Map(enriched.map((t) => [t.fileId, t]));
      const merged = queueRef.current.map((t) => {
        const e = byId.get(t.fileId);
        return e ? { ...e, streamUrl: t.streamUrl } : t;
      });
      commitQueue(merged, queueIndexRef.current);
      const cur = currentTrackRef.current;
      const e = cur ? byId.get(cur.fileId) : undefined;
      if (cur && e) setCurrentTrack({ ...e, streamUrl: cur.streamUrl });
    },
    [commitQueue, setCurrentTrack],
  );

  // A track queued straight from a file listing has no tags yet: fetch them in
  // the background. A failed fetch leaves the bare track as it is.
  const enrichBareTrack = useCallback(
    async (track: Track) => {
      if (track.title !== null || track.artist !== null) return;
      try {
        const meta = await mediaApi.getMetadata(track.fileId);
        mergeTrackTags([mediaApi.buildTrack({ id: track.fileId, filename: track.filename }, meta)]);
      } catch {
        // keep the bare track
      }
    },
    [mergeTrackTags],
  );

  const playFiles = useCallback(
    async (files: FileRecord[], startIndex: number) => {
      const audioFiles = files.filter(isAudioFile);
      if (audioFiles.length === 0) return;

      const startFile = files[startIndex];
      const audioIdx = audioFiles.findIndex((f) => f.id === startFile?.id);
      const idx = audioIdx >= 0 ? audioIdx : 0;

      const basicTracks = audioFiles.map((file) => mediaApi.buildTrack(file));
      const gen = ++queueGenRef.current;
      commitQueue(basicTracks, idx);
      resetShuffleOrder(basicTracks.length, idx);
      void startPlayback(basicTracks[idx]!);

      const enriched = await mapLimit(audioFiles, METADATA_CONCURRENCY, async (file, i) => {
        try {
          const meta = await mediaApi.getMetadata(file.id);
          return mediaApi.buildTrack(file, meta);
        } catch {
          return basicTracks[i]!;
        }
      });
      if (gen !== queueGenRef.current) return; // a different queue is playing now
      mergeTrackTags(enriched);
    },
    [commitQueue, mergeTrackTags, resetShuffleOrder, startPlayback],
  );

  const playQueueIndex = useCallback(
    (index: number) => {
      const track = queueRef.current[index];
      if (!track) return;
      commitIndex(index);
      if (isShuffledRef.current) {
        const pos = shuffleOrderRef.current.indexOf(index);
        if (pos >= 0) shufflePosRef.current = pos;
      }
      void startPlayback(track);
    },
    [commitIndex, startPlayback],
  );

  const nextTrack = useCallback(() => {
    advance(1, 'cut');
  }, [advance]);

  const prevTrack = useCallback(() => {
    if (queueRef.current.length === 0) return;
    if (adapter.getState().currentTime > 3) {
      adapter.seekTo(0);
      return;
    }
    advance(-1, 'cut');
  }, [adapter, advance]);

  // Forward OS lock-screen / notification Next/Prev to the queue.
  useEffect(() => {
    const unsubNext = adapter.onRemoteNext(() => nextTrack());
    const unsubPrev = adapter.onRemotePrev(() => prevTrack());
    return () => {
      unsubNext();
      unsubPrev();
    };
  }, [adapter, nextTrack, prevTrack]);

  const togglePlay = useCallback(() => {
    const track = currentTrackRef.current;
    if (!track) return;
    if (adapter.getState().isPlaying) {
      adapter.pause();
      return;
    }
    // After a failed load the element has no usable source: play() would do
    // nothing. Reload the track (fresh token) and resume where it stopped.
    if (playbackErrorRef.current) {
      void startPlayback(track, 'cut', adapter.getState().currentTime);
      return;
    }
    void adapter.play();
  }, [adapter, startPlayback]);

  const seekTo = useCallback(
    (time: number) => {
      adapter.seekTo(time);
    },
    [adapter],
  );

  const setVolume = useCallback(
    (v: number) => {
      const clamped = Math.max(0, Math.min(1, v));
      adapter.setVolume(clamped);
      persistence?.setVolume?.(clamped);
    },
    [adapter, persistence],
  );

  const toggleMute = useCallback(() => {
    const next = !adapter.getState().isMuted;
    adapter.setMuted(next);
    persistence?.setMuted?.(next);
  }, [adapter, persistence]);

  const insertNext = useCallback(
    (track: Track) => {
      void enrichBareTrack(track);
      const q = queueRef.current;
      if (q.length === 0 || !currentTrackRef.current) {
        playTrack(track);
        return;
      }
      const at = queueIndexRef.current + 1;
      const next = [...q.slice(0, at), track, ...q.slice(at)];
      if (isShuffledRef.current) {
        shuffleOrderRef.current = insertIntoOrder(shuffleOrderRef.current, shufflePosRef.current, at);
      }
      commitQueue(next, queueIndexRef.current);
    },
    [commitQueue, enrichBareTrack, playTrack],
  );

  const appendToQueue = useCallback(
    (track: Track) => {
      void enrichBareTrack(track);
      const q = queueRef.current;
      if (q.length === 0 || !currentTrackRef.current) {
        playTrack(track);
        return;
      }
      if (isShuffledRef.current) shuffleOrderRef.current = [...shuffleOrderRef.current, q.length];
      commitQueue([...q, track], queueIndexRef.current);
    },
    [commitQueue, enrichBareTrack, playTrack],
  );

  const reorderQueue = useCallback(
    (fromIndex: number, toIndex: number) => {
      const q = queueRef.current;
      const inRange = (i: number) => i >= 0 && i < q.length;
      if (!inRange(fromIndex) || !inRange(toIndex) || fromIndex === toIndex) return;
      if (isShuffledRef.current) {
        shuffleOrderRef.current = remapOrderForMove(shuffleOrderRef.current, fromIndex, toIndex);
      }
      commitQueue(
        moveItem(q, fromIndex, toIndex),
        adjustQueueIndex(queueIndexRef.current, fromIndex, toIndex),
      );
    },
    [commitQueue],
  );

  const toggleShuffle = useCallback(() => {
    const next = !isShuffledRef.current;
    isShuffledRef.current = next;
    resetShuffleOrder(queueRef.current.length, queueIndexRef.current);
    setIsShuffledState(next);
    persistence?.setShuffle(next);
  }, [persistence, resetShuffleOrder]);

  const cycleRepeat = useCallback(() => {
    const prev = repeatModeRef.current;
    const next: RepeatMode = prev === 'off' ? 'all' : prev === 'all' ? 'one' : 'off';
    repeatModeRef.current = next;
    setRepeatModeState(next);
    persistence?.setRepeat(next);
  }, [persistence]);

  const setCrossfadeDuration = useCallback(
    (d: number) => {
      const clamped = clampCrossfade(d);
      crossfadeRef.current = clamped;
      setCrossfadeDurationState(clamped);
      persistence?.setCrossfade(clamped);
    },
    [persistence],
  );

  // Mid-stream token recovery: a recoverable playback error is most often an
  // expired token-in-query on a Range request. Reload the current track with a
  // freshly re-tokenised URL and resume at the saved position. One attempt per
  // error episode (recoveryRef) so a genuinely-broken source can't loop.
  // Skipped when the user has already moved on: a newer load is still resolving
  // its URL, or the current queue entry is no longer the errored track. Reloading
  // then would bring back the old track and cancel the skip.
  useEffect(() => {
    const unsubError = adapter.onError((err) => {
      const track = currentTrackRef.current;
      if (!track) return;
      if (loadInFlightRef.current !== null) return;
      const queued = queueRef.current[queueIndexRef.current];
      if (queued && queued.fileId !== track.fileId) return;
      if (!err.recoverable) {
        setPlaybackError('Playback failed. Tap play to retry.');
        return;
      }
      const resumeAt = adapter.getState().currentTime;
      const guard = recoveryRef.current;
      if (guard && guard.fileId === track.fileId && guard.attempted) {
        // Already retried this episode and it failed again → give up, surface it.
        setPlaybackError('Playback failed. Tap play to retry.');
        return;
      }
      recoveryRef.current = { fileId: track.fileId, position: resumeAt, attempted: true };
      const seq = ++loadSeqRef.current;
      void (async () => {
        try {
          const freshUrl = await mediaApi.getStreamUrl(track.fileId);
          if (seq !== loadSeqRef.current) return; // user moved on meanwhile
          if (freshUrl !== track.streamUrl) setCurrentTrack({ ...track, streamUrl: freshUrl });
          pendingResumeRef.current = resumeAt > 0 ? resumeAt : null;
          adapter.load(freshUrl, track);
          await adapter.play();
        } catch {
          setPlaybackError('Playback failed. Tap play to retry.');
        }
      })();
    });
    return () => unsubError();
  }, [adapter, setCurrentTrack, setPlaybackError]);

  const value: PlayerContextValue = useMemo(
    () => ({
      currentTrack,
      queue,
      queueIndex,
      isPlaying: adapterState.isPlaying,
      currentTime: adapterState.currentTime,
      duration: adapterState.duration,
      volume: adapterState.volume,
      isMuted: adapterState.isMuted,
      isBuffering: adapterState.isBuffering ?? false,
      playTrack,
      playFiles,
      playQueueIndex,
      nextTrack,
      prevTrack,
      togglePlay,
      seekTo,
      setVolume,
      toggleMute,
      insertNext,
      appendToQueue,
      reorderQueue,
      isShuffled,
      toggleShuffle,
      repeatMode,
      cycleRepeat,
      crossfadeDuration,
      setCrossfadeDuration,
      playbackError,
      nativeElement: adapter.getNativeElement(),
    }),
    [
      currentTrack,
      queue,
      queueIndex,
      adapterState,
      playbackError,
      playTrack,
      playFiles,
      playQueueIndex,
      nextTrack,
      prevTrack,
      togglePlay,
      seekTo,
      setVolume,
      toggleMute,
      insertNext,
      appendToQueue,
      reorderQueue,
      isShuffled,
      toggleShuffle,
      repeatMode,
      cycleRepeat,
      crossfadeDuration,
      setCrossfadeDuration,
      adapter,
    ],
  );

  return <PlayerContext value={value}>{children}</PlayerContext>;
}
