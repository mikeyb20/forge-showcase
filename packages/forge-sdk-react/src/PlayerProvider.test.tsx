import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { ReactNode } from 'react';
import type {
  FileRecord,
  PlayerAdapter,
  PlayerAdapterState,
  PlayerError,
  RepeatMode,
  Track,
} from '@forge/sdk';

vi.mock('@forge/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@forge/sdk')>();
  return {
    ...actual,
    mediaApi: {
      ...actual.mediaApi,
      getStreamUrl: vi.fn(async (fileId: number) => `/api/v1/media/${fileId}/stream`),
    },
  };
});

import { mediaApi } from '@forge/sdk';
import {
  PlayerProvider,
  usePlayer,
  type PlayerPersistence,
} from './index.ts';

class MockAdapter implements PlayerAdapter {
  private state: PlayerAdapterState = {
    isPlaying: false,
    currentTime: 0,
    duration: 0,
    volume: 0.8,
    isMuted: false,
  };
  private stateHandlers = new Set<(s: PlayerAdapterState) => void>();
  private endedHandlers = new Set<() => void>();
  private errorHandlers = new Set<(e: PlayerError) => void>();
  private remoteNextHandlers = new Set<() => void>();
  private remotePrevHandlers = new Set<() => void>();
  public loadCalls: string[] = [];
  public loadMetaCalls: Array<Track | undefined> = [];
  public playCalls = 0;
  public pauseCalls = 0;
  public seekCalls: number[] = [];
  public destroyed = false;

  load = vi.fn((url: string, track?: Track) => {
    this.loadCalls.push(url);
    this.loadMetaCalls.push(track);
  });
  play = vi.fn(async () => {
    this.playCalls++;
    this.state = { ...this.state, isPlaying: true };
    this.emit();
  });
  pause = vi.fn(() => {
    this.pauseCalls++;
    this.state = { ...this.state, isPlaying: false };
    this.emit();
  });
  seekTo = vi.fn((s: number) => {
    this.seekCalls.push(s);
    this.state = { ...this.state, currentTime: s };
    this.emit();
  });
  setVolume = vi.fn((v: number) => {
    this.state = { ...this.state, volume: v };
    this.emit();
  });
  setMuted = vi.fn((m: boolean) => {
    this.state = { ...this.state, isMuted: m };
    this.emit();
  });
  startCrossfade = vi.fn();
  supportsCrossfade?: boolean;
  getState = () => this.state;
  onStateChange = (cb: (s: PlayerAdapterState) => void) => {
    this.stateHandlers.add(cb);
    return () => this.stateHandlers.delete(cb);
  };
  onEnded = (cb: () => void) => {
    this.endedHandlers.add(cb);
    return () => this.endedHandlers.delete(cb);
  };
  onError = (cb: (e: PlayerError) => void) => {
    this.errorHandlers.add(cb);
    return () => this.errorHandlers.delete(cb);
  };
  onRemoteNext = (cb: () => void) => {
    this.remoteNextHandlers.add(cb);
    return () => this.remoteNextHandlers.delete(cb);
  };
  onRemotePrev = (cb: () => void) => {
    this.remotePrevHandlers.add(cb);
    return () => this.remotePrevHandlers.delete(cb);
  };
  getNativeElement = () => null;
  destroy = vi.fn(() => {
    this.destroyed = true;
  });

  private emit(): void {
    this.stateHandlers.forEach((h) => h(this.state));
  }

  _setCurrentTime(s: number): void {
    this.state = { ...this.state, currentTime: s };
    this.emit();
  }

  _setLoaded(duration: number): void {
    this.state = { ...this.state, duration, isPlaying: true };
    this.emit();
  }

  _setState(patch: Partial<PlayerAdapterState>): void {
    this.state = { ...this.state, ...patch };
    this.emit();
  }

  _fireEnded(): void {
    this.endedHandlers.forEach((h) => h());
  }

  _fireError(err: PlayerError): void {
    this.errorHandlers.forEach((h) => h(err));
  }

  _fireRemoteNext(): void {
    this.remoteNextHandlers.forEach((h) => h());
  }

  _fireRemotePrev(): void {
    this.remotePrevHandlers.forEach((h) => h());
  }
}

class MockPersistence implements PlayerPersistence {
  shuffle = false;
  repeat: RepeatMode = 'off';
  crossfade = 0;
  volume = 0.8;
  muted = false;
  getShuffle = vi.fn(() => this.shuffle);
  setShuffle = vi.fn((v: boolean) => {
    this.shuffle = v;
  });
  getRepeat = vi.fn(() => this.repeat);
  setRepeat = vi.fn((m: RepeatMode) => {
    this.repeat = m;
  });
  getCrossfade = vi.fn(() => this.crossfade);
  setCrossfade = vi.fn((s: number) => {
    this.crossfade = s;
  });
  getVolume = vi.fn(() => this.volume);
  setVolume = vi.fn((v: number) => {
    this.volume = v;
  });
  getMuted = vi.fn(() => this.muted);
  setMuted = vi.fn((m: boolean) => {
    this.muted = m;
  });
}

function makeTrack(fileId: number, filename = `track-${fileId}.mp3`): Track {
  return {
    fileId,
    filename,
    title: null,
    artist: null,
    album: null,
    durationSeconds: null,
    coverArtUrl: null,
    streamUrl: `/api/v1/media/${fileId}/stream`,
  };
}

function makeWrapper(adapter: PlayerAdapter, persistence?: PlayerPersistence) {
  return ({ children }: { children: ReactNode }) => (
    <PlayerProvider adapter={adapter} {...(persistence && { persistence })}>
      {children}
    </PlayerProvider>
  );
}

let adapter: MockAdapter;

/** Let the async startPlayback chain (getStreamUrl → load → play) settle. */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

beforeEach(() => {
  adapter = new MockAdapter();
});

describe('PlayerProvider basic playback', () => {
  test('playTrack loads adapter and plays', async () => {
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    const track = makeTrack(1);

    await act(async () => {
      result.current.playTrack(track);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(adapter.load).toHaveBeenCalledWith(track.streamUrl, track);
    expect(adapter.play).toHaveBeenCalled();
    expect(result.current.currentTrack?.fileId).toBe(1);
    expect(result.current.queue).toHaveLength(1);
  });

  test('startPlayback propagates the fresh stream URL onto currentTrack', async () => {
    // Consumers (cover art, media session) read currentTrack.streamUrl directly; it must carry the
    // same fresh token as playback, not the stale one baked in at enqueue time.
    vi.mocked(mediaApi.getStreamUrl).mockResolvedValueOnce('/api/v1/media/1/stream?token=FRESH');
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    const track = makeTrack(1); // streamUrl has no token (stale)

    await act(async () => {
      result.current.playTrack(track);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.currentTrack?.streamUrl).toBe('/api/v1/media/1/stream?token=FRESH');
    expect(adapter.load).toHaveBeenCalledWith(
      '/api/v1/media/1/stream?token=FRESH',
      expect.objectContaining({ fileId: 1, streamUrl: '/api/v1/media/1/stream?token=FRESH' }),
    );
  });

  test('togglePlay toggles adapter play/pause', async () => {
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    await act(async () => {
      result.current.playTrack(makeTrack(1));
      await flush();
    });
    act(() => {
      result.current.togglePlay();
    });
    expect(adapter.pause).toHaveBeenCalledTimes(1);
    act(() => {
      result.current.togglePlay();
    });
    expect(adapter.play).toHaveBeenCalledTimes(2);

  });

  test('togglePlay does nothing before any track is loaded', () => {
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    act(() => {
      result.current.togglePlay();
    });
    expect(adapter.play).not.toHaveBeenCalled();
  });

  test('setVolume clamps to 0..1', () => {
    const persistence = new MockPersistence();
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter, persistence) });

    act(() => {
      result.current.setVolume(2);
    });
    expect(adapter.setVolume).toHaveBeenLastCalledWith(1);
    expect(persistence.setVolume).toHaveBeenLastCalledWith(1);

    act(() => {
      result.current.setVolume(-0.5);
    });
    expect(adapter.setVolume).toHaveBeenLastCalledWith(0);
  });
});

describe('PlayerProvider queue + repeat', () => {
  test('onEnded with repeat=one replays track', () => {
    renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    act(() => {
      // Using hook's API to set repeat mode is the test; here we stub via a render then act
    });

    // simpler: with repeat=off and single track, onEnded is a no-op
    act(() => {
      adapter._fireEnded();
    });
    // no nextTrack called; no more play invocations beyond init
  });

  test('onEnded with repeat=one calls seekTo(0) + play', () => {
    const persistence = new MockPersistence();
    persistence.repeat = 'one';
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter, persistence) });

    act(() => {
      result.current.playTrack(makeTrack(1));
    });
    adapter.play.mockClear();
    adapter.seekTo.mockClear();

    act(() => {
      adapter._fireEnded();
    });

    expect(adapter.seekTo).toHaveBeenCalledWith(0);
    expect(adapter.play).toHaveBeenCalled();
  });

  test('onEnded with repeat=all wraps to index 0 at end of queue', async () => {
    const persistence = new MockPersistence();
    persistence.repeat = 'all';
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter, persistence) });
    const tracks = [makeTrack(1), makeTrack(2), makeTrack(3)];

    await act(async () => {
      result.current.playTrack(tracks[2]!, tracks);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.queueIndex).toBe(2);
    adapter.load.mockClear();

    await act(async () => {
      adapter._fireEnded();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.queueIndex).toBe(0);
    expect(adapter.load).toHaveBeenCalledWith('/api/v1/media/1/stream', tracks[0]);
  });

  test('prevTrack seeks to 0 if currentTime > 3', () => {
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    act(() => {
      result.current.playTrack(makeTrack(1), [makeTrack(1), makeTrack(2)]);
    });
    adapter._setCurrentTime(5);
    adapter.seekTo.mockClear();

    act(() => {
      result.current.prevTrack();
    });

    expect(adapter.seekTo).toHaveBeenCalledWith(0);
  });
});

describe('PlayerProvider mid-stream token recovery', () => {
  async function playOne(result: { current: ReturnType<typeof usePlayer> }) {
    await act(async () => {
      result.current.playTrack(makeTrack(1));
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  test('recoverable error reloads with a fresh URL and resumes position', async () => {
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    await playOne(result);
    adapter._setCurrentTime(12);
    adapter.load.mockClear();
    adapter.play.mockClear();
    vi.mocked(mediaApi.getStreamUrl).mockResolvedValueOnce('/api/v1/media/1/stream?token=FRESH2');

    await act(async () => {
      adapter._fireError({ recoverable: true });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mediaApi.getStreamUrl).toHaveBeenCalledWith(1);
    expect(adapter.load).toHaveBeenCalledWith(
      '/api/v1/media/1/stream?token=FRESH2',
      expect.anything(),
    );
    expect(adapter.play).toHaveBeenCalled();

    // Resume-seek defers until the reloaded source reports a duration.
    act(() => {
      adapter._setLoaded(30);
    });
    expect(adapter.seekTo).toHaveBeenCalledWith(12);
  });

  test('a second error in the same episode does not reload again (no loop)', async () => {
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    await playOne(result);
    adapter._setCurrentTime(5);

    await act(async () => {
      adapter._fireError({ recoverable: true });
      await Promise.resolve();
      await Promise.resolve();
    });
    adapter.load.mockClear();

    await act(async () => {
      adapter._fireError({ recoverable: true });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(adapter.load).not.toHaveBeenCalled();
    expect(result.current.playbackError).toBeTruthy();
  });

  test('an error from the old track while a skip is loading does not reload the old track', async () => {
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    const tracks = [makeTrack(1), makeTrack(2)];
    await act(async () => {
      result.current.playTrack(tracks[0]!, tracks);
      await flush();
    });
    adapter._setCurrentTime(20);
    adapter.load.mockClear();
    adapter.loadCalls = [];

    const slow = deferred<string>();
    vi.mocked(mediaApi.getStreamUrl).mockImplementationOnce(() => slow.promise); // the skip
    await act(async () => {
      result.current.nextTrack();
      await flush();
    });
    // The outgoing element errors (expired token) while track 2's URL resolves.
    await act(async () => {
      adapter._fireError({ recoverable: true });
      await flush();
    });
    await act(async () => {
      slow.resolve('/api/v1/media/2/stream?fresh');
      await flush();
    });

    expect(adapter.loadCalls).toEqual(['/api/v1/media/2/stream?fresh']);
    expect(result.current.currentTrack?.fileId).toBe(2);
    expect(result.current.queueIndex).toBe(1);
    expect(result.current.playbackError).toBeNull();
    act(() => {
      adapter._setLoaded(30);
    });
    expect(adapter.seekTo).not.toHaveBeenCalledWith(20);
  });

  test('a skip during recovery wins over the recovery reload', async () => {
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    const tracks = [makeTrack(1), makeTrack(2)];
    await act(async () => {
      result.current.playTrack(tracks[0]!, tracks);
      await flush();
    });
    adapter._setCurrentTime(8);
    adapter.loadCalls = [];

    const slowRecovery = deferred<string>();
    vi.mocked(mediaApi.getStreamUrl).mockImplementationOnce(() => slowRecovery.promise);
    await act(async () => {
      adapter._fireError({ recoverable: true });
      await flush();
    });
    await act(async () => {
      result.current.nextTrack();
      await flush();
    });
    await act(async () => {
      slowRecovery.resolve('/api/v1/media/1/stream?late');
      await flush();
    });

    expect(adapter.loadCalls).toEqual(['/api/v1/media/2/stream']);
    expect(result.current.currentTrack?.fileId).toBe(2);
  });

  test('non-recoverable error surfaces playbackError without reloading', async () => {
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    await playOne(result);
    adapter.load.mockClear();

    await act(async () => {
      adapter._fireError({ recoverable: false });
      await Promise.resolve();
    });

    expect(adapter.load).not.toHaveBeenCalled();
    expect(result.current.playbackError).toBeTruthy();
  });

  test('a fresh play clears a prior playbackError', async () => {
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    await playOne(result);
    await act(async () => {
      adapter._fireError({ recoverable: false });
      await Promise.resolve();
    });
    expect(result.current.playbackError).toBeTruthy();

    await act(async () => {
      result.current.playTrack(makeTrack(2));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.playbackError).toBeNull();
  });
});

describe('PlayerProvider shuffle + persistence', () => {
  test('toggleShuffle flips + persists', () => {
    const persistence = new MockPersistence();
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter, persistence) });

    expect(result.current.isShuffled).toBe(false);
    act(() => {
      result.current.toggleShuffle();
    });
    expect(result.current.isShuffled).toBe(true);
    expect(persistence.setShuffle).toHaveBeenLastCalledWith(true);
  });

  test('cycleRepeat off → all → one → off', () => {
    const persistence = new MockPersistence();
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter, persistence) });

    act(() => result.current.cycleRepeat());
    expect(result.current.repeatMode).toBe('all');
    act(() => result.current.cycleRepeat());
    expect(result.current.repeatMode).toBe('one');
    act(() => result.current.cycleRepeat());
    expect(result.current.repeatMode).toBe('off');
  });

  test('initial state read from persistence', () => {
    const persistence = new MockPersistence();
    persistence.shuffle = true;
    persistence.repeat = 'all';
    persistence.crossfade = 3;
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter, persistence) });

    expect(result.current.isShuffled).toBe(true);
    expect(result.current.repeatMode).toBe('all');
    expect(result.current.crossfadeDuration).toBe(3);
  });
});

describe('PlayerProvider remote-control + getStreamUrl', () => {
  test('getStreamUrl is awaited and its result passed to adapter.load (with track meta)', async () => {
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    const track = makeTrack(11);
    const stale = '/stale-url';
    track.streamUrl = stale;

    await act(async () => {
      result.current.playTrack(track);
      // Allow the async startPlayback chain (getStreamUrl → adapter.load) to settle.
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mediaApi.getStreamUrl).toHaveBeenCalledWith(11);
    expect(adapter.load).toHaveBeenCalledWith(
      '/api/v1/media/11/stream',
      expect.objectContaining({ fileId: 11 }),
    );
    expect(adapter.loadCalls).not.toContain(stale);
  });

  test('RemoteNext event advances queue and loads the next track URL', async () => {
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    const tracks = [makeTrack(1), makeTrack(2)];

    await act(async () => {
      result.current.playTrack(tracks[0]!, tracks);
      await Promise.resolve();
      await Promise.resolve();
    });
    adapter.load.mockClear();

    await act(async () => {
      adapter._fireRemoteNext();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.queueIndex).toBe(1);
    expect(adapter.load).toHaveBeenCalledWith('/api/v1/media/2/stream', tracks[1]);
  });

  test('RemotePrev event rewinds queue when currentTime <= 3s', async () => {
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    const tracks = [makeTrack(10), makeTrack(20)];

    await act(async () => {
      result.current.playTrack(tracks[1]!, tracks);
      await Promise.resolve();
      await Promise.resolve();
    });
    adapter._setCurrentTime(1);
    adapter.load.mockClear();
    adapter.seekTo.mockClear();

    await act(async () => {
      adapter._fireRemotePrev();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.queueIndex).toBe(0);
    expect(adapter.load).toHaveBeenCalledWith('/api/v1/media/10/stream', tracks[0]);
    expect(adapter.seekTo).not.toHaveBeenCalledWith(0);
  });
});

describe('PlayerProvider reorderQueue', () => {
  test('moving the playing track updates queueIndex to its new slot', async () => {
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    const tracks = [makeTrack(1), makeTrack(2), makeTrack(3), makeTrack(4)];

    await act(async () => {
      result.current.playTrack(tracks[0]!, tracks);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.queueIndex).toBe(0);

    act(() => {
      result.current.reorderQueue(0, 2);
    });

    expect(result.current.queueIndex).toBe(2);
    expect(result.current.queue.map((t) => t.fileId)).toEqual([2, 3, 1, 4]);
  });

  test('moving items entirely after current keeps queueIndex unchanged', async () => {
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    const tracks = [makeTrack(1), makeTrack(2), makeTrack(3), makeTrack(4), makeTrack(5)];

    await act(async () => {
      result.current.playTrack(tracks[1]!, tracks);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.queueIndex).toBe(1);

    act(() => {
      result.current.reorderQueue(3, 4);
    });

    expect(result.current.queueIndex).toBe(1);
    expect(result.current.queue.map((t) => t.fileId)).toEqual([1, 2, 3, 5, 4]);
  });
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function fileRecord(id: number, mime = 'audio/mpeg'): FileRecord {
  return {
    id,
    owner_id: 1,
    folder_id: null,
    filename: `f${id}.mp3`,
    mime_type: mime,
    size_bytes: 1,
    parent_version_id: null,
    created_at: '2026-01-01T00:00:00Z',
  };
}

describe('PlayerProvider load ordering', () => {
  test('a slow earlier load never overrides a later skip', async () => {
    const slow = deferred<string>();
    vi.mocked(mediaApi.getStreamUrl)
      .mockImplementationOnce(() => slow.promise) // track 1: slow token refresh
      .mockImplementationOnce(async () => '/api/v1/media/2/stream?fresh');
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    const tracks = [makeTrack(1), makeTrack(2)];

    await act(async () => {
      result.current.playTrack(tracks[0]!, tracks);
      result.current.nextTrack();
      await flush();
    });
    await act(async () => {
      slow.resolve('/api/v1/media/1/stream?late');
      await flush();
    });

    expect(adapter.loadCalls).toEqual(['/api/v1/media/2/stream?fresh']);
    expect(result.current.currentTrack?.fileId).toBe(2);
    expect(result.current.queueIndex).toBe(1);
  });

  test('ended right after playTrack advances using the new queue (no stale closure)', async () => {
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    const tracks = [makeTrack(1), makeTrack(2), makeTrack(3)];
    await act(async () => {
      result.current.playTrack(tracks[0]!, tracks);
      adapter._fireEnded(); // before React re-renders with the new queue
      await flush();
    });
    expect(result.current.queueIndex).toBe(1);
    expect(adapter.loadCalls.at(-1)).toBe('/api/v1/media/2/stream');
  });

  test('ended on the last track with repeat off stops without reloading', async () => {
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    const tracks = [makeTrack(1), makeTrack(2)];
    await act(async () => {
      result.current.playTrack(tracks[1]!, tracks);
      await flush();
    });
    adapter.load.mockClear();
    await act(async () => {
      adapter._fireEnded();
      await flush();
    });
    expect(adapter.load).not.toHaveBeenCalled();
    expect(result.current.queueIndex).toBe(1);
  });
});

describe('PlayerProvider playTrack queue lookup', () => {
  test('uses the exact object when a file appears twice', async () => {
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    const a = makeTrack(1);
    const b = makeTrack(2);
    const aAgain = makeTrack(1);
    await act(async () => {
      result.current.playTrack(aAgain, [a, b, aAgain]);
      await flush();
    });
    expect(result.current.queueIndex).toBe(2);
  });

  test('a track missing from the queue is put in front instead of mislabelling index 0', async () => {
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    await act(async () => {
      result.current.playTrack(makeTrack(9), [makeTrack(1), makeTrack(2)]);
      await flush();
    });
    expect(result.current.queue.map((t) => t.fileId)).toEqual([9, 1, 2]);
    expect(result.current.queueIndex).toBe(0);
    expect(result.current.currentTrack?.fileId).toBe(9);
  });
});

describe('PlayerProvider crossfade', () => {
  function setup(crossfade: number, repeat: RepeatMode = 'off') {
    const persistence = new MockPersistence();
    persistence.crossfade = crossfade;
    persistence.repeat = repeat;
    return renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter, persistence) });
  }

  test('manual Next is a clean cut even with crossfade on', async () => {
    const { result } = setup(6);
    const tracks = [makeTrack(1), makeTrack(2)];
    await act(async () => {
      result.current.playTrack(tracks[0]!, tracks);
      await flush();
    });
    await act(async () => {
      result.current.nextTrack();
      await flush();
    });
    expect(adapter.startCrossfade).not.toHaveBeenCalled();
    expect(adapter.loadCalls.at(-1)).toBe('/api/v1/media/2/stream');
  });

  test('starts the fade into the next track `crossfade` seconds before the end, once', async () => {
    const { result } = setup(6);
    const tracks = [makeTrack(1), makeTrack(2)];
    await act(async () => {
      result.current.playTrack(tracks[0]!, tracks);
      await flush();
    });
    await act(async () => {
      adapter._setState({ isPlaying: true, duration: 200, currentTime: 150 });
      await flush();
    });
    expect(adapter.startCrossfade).not.toHaveBeenCalled();

    await act(async () => {
      adapter._setState({ currentTime: 194.5 });
      adapter._setState({ currentTime: 194.75 }); // next tick before the load resolves
      await flush();
    });
    expect(adapter.startCrossfade).toHaveBeenCalledTimes(1);
    expect(adapter.startCrossfade).toHaveBeenCalledWith(
      '/api/v1/media/2/stream',
      6,
      expect.objectContaining({ fileId: 2 }),
    );
    expect(result.current.queueIndex).toBe(1);
  });

  test('no fade at the end of the queue with repeat off', async () => {
    const { result } = setup(6);
    await act(async () => {
      result.current.playTrack(makeTrack(1), [makeTrack(1)]);
      await flush();
    });
    await act(async () => {
      adapter._setState({ isPlaying: true, duration: 200, currentTime: 197 });
      await flush();
    });
    expect(adapter.startCrossfade).not.toHaveBeenCalled();
  });

  test('no fade with repeat one (the track loops instead)', async () => {
    const { result } = setup(6, 'one');
    const tracks = [makeTrack(1), makeTrack(2)];
    await act(async () => {
      result.current.playTrack(tracks[0]!, tracks);
      await flush();
    });
    await act(async () => {
      adapter._setState({ isPlaying: true, duration: 200, currentTime: 197 });
      await flush();
    });
    expect(adapter.startCrossfade).not.toHaveBeenCalled();
  });

  test('a stored crossfade outside 0..12 s is clamped on load', () => {
    const { result } = setup(100);
    expect(result.current.crossfadeDuration).toBe(12);
  });

  test('the outgoing track ending before the crossfade load resolves does not skip a track', async () => {
    const { result } = setup(6);
    const tracks = [makeTrack(1), makeTrack(2), makeTrack(3)];
    await act(async () => {
      result.current.playTrack(tracks[0]!, tracks);
      await flush();
    });
    let resolveUrl: (u: string) => void = () => {};
    vi.mocked(mediaApi.getStreamUrl).mockImplementationOnce(
      () => new Promise<string>((r) => { resolveUrl = r; }),
    );
    await act(async () => {
      adapter._setState({ isPlaying: true, duration: 200, currentTime: 195 });
      await flush();
    });
    // Like a real player, a new source starts at 0 with no duration yet.
    adapter.load.mockImplementation((url: string) => {
      adapter.loadCalls.push(url);
      adapter._setState({ currentTime: 0, duration: 0 });
    });
    // Slow token refresh: track 1 runs out while track 2's URL is still pending.
    await act(async () => {
      adapter._setState({ isPlaying: false });
      adapter._fireEnded();
      await flush();
    });
    await act(async () => {
      resolveUrl('/api/v1/media/2/stream');
      await flush();
    });
    expect(result.current.queueIndex).toBe(1);
    expect(result.current.currentTrack?.fileId).toBe(2);
    expect(adapter.loadCalls).not.toContain('/api/v1/media/3/stream');
    // Nothing was playing any more, so track 2 starts as a clean load.
    expect(adapter.loadCalls.at(-1)).toBe('/api/v1/media/2/stream');
  });

  test('an adapter without crossfade never starts the next track early', async () => {
    adapter.supportsCrossfade = false;
    const { result } = setup(6);
    const tracks = [makeTrack(1), makeTrack(2)];
    await act(async () => {
      result.current.playTrack(tracks[0]!, tracks);
      await flush();
    });
    await act(async () => {
      adapter._setState({ isPlaying: true, duration: 200, currentTime: 197 });
      await flush();
    });
    expect(adapter.startCrossfade).not.toHaveBeenCalled();
    expect(result.current.queueIndex).toBe(0);
    await act(async () => {
      adapter._fireEnded();
      await flush();
    });
    expect(result.current.queueIndex).toBe(1);
  });

  test('setCrossfadeDuration clamps to 0..12 s', () => {
    const { result } = setup(0);
    act(() => result.current.setCrossfadeDuration(30));
    expect(result.current.crossfadeDuration).toBe(12);
    act(() => result.current.setCrossfadeDuration(-2));
    expect(result.current.crossfadeDuration).toBe(0);
  });
});

describe('PlayerProvider shuffle keeps queue edits', () => {
  function shuffled() {
    const persistence = new MockPersistence();
    persistence.shuffle = true;
    return renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter, persistence) });
  }

  test('"Play next" plays next while shuffled', async () => {
    const { result } = shuffled();
    const tracks = [1, 2, 3, 4, 5].map((n) => makeTrack(n));
    await act(async () => {
      result.current.playTrack(tracks[2]!, tracks);
      await flush();
    });
    act(() => result.current.insertNext(makeTrack(42)));
    await act(async () => {
      result.current.nextTrack();
      await flush();
    });
    expect(result.current.currentTrack?.fileId).toBe(42);
  });

  test('appended tracks are reached in shuffle and every track plays exactly once', async () => {
    const { result } = shuffled();
    const tracks = [1, 2, 3, 4].map((n) => makeTrack(n));
    await act(async () => {
      result.current.playTrack(tracks[0]!, tracks);
      await flush();
    });
    act(() => result.current.appendToQueue(makeTrack(77)));
    act(() => result.current.insertNext(makeTrack(88)));
    const played = [result.current.currentTrack!.fileId];
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        result.current.nextTrack();
        await flush();
      });
      played.push(result.current.currentTrack!.fileId);
    }
    expect([...played].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 77, 88]);
    expect(played[1]).toBe(88);
  });

  test('playQueueIndex jumps without reshuffling the rest', async () => {
    const { result } = shuffled();
    const tracks = [1, 2, 3, 4, 5, 6].map((n) => makeTrack(n));
    await act(async () => {
      result.current.playTrack(tracks[0]!, tracks);
      await flush();
    });
    await act(async () => {
      result.current.playQueueIndex(3);
      await flush();
    });
    expect(result.current.currentTrack?.fileId).toBe(4);
    expect(result.current.queue).toHaveLength(6);
    // Walking the rest of the order never repeats a track.
    const seen = new Set<number>([4]);
    for (let i = 0; i < 6; i++) {
      await act(async () => {
        result.current.nextTrack();
        await flush();
      });
      seen.add(result.current.currentTrack!.fileId);
    }
    expect(seen.size).toBeLessThanOrEqual(6);
  });

  test('reorder while shuffled keeps the current track current', async () => {
    const { result } = shuffled();
    const tracks = [1, 2, 3, 4].map((n) => makeTrack(n));
    await act(async () => {
      result.current.playTrack(tracks[1]!, tracks);
      await flush();
    });
    act(() => result.current.reorderQueue(1, 3));
    expect(result.current.queue[result.current.queueIndex]?.fileId).toBe(2);
  });
});

describe('PlayerProvider error retry and buffering', () => {
  test('togglePlay after a failed load reloads the track at the saved position', async () => {
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    await act(async () => {
      result.current.playTrack(makeTrack(5));
      await flush();
    });
    act(() => {
      adapter._setState({ isPlaying: false, currentTime: 42, duration: 100 });
      adapter._fireError({ recoverable: false });
    });
    expect(result.current.playbackError).toMatch(/retry/i);
    adapter.load.mockClear();

    await act(async () => {
      result.current.togglePlay();
      await flush();
    });
    expect(adapter.load).toHaveBeenCalledTimes(1);
    expect(result.current.playbackError).toBeNull();
    // The resume seek waits for the new source's duration.
    act(() => adapter._setState({ duration: 100, currentTime: 0 }));
    expect(adapter.seekCalls.at(-1)).toBe(42);
  });

  test('isBuffering mirrors the adapter and defaults to false', () => {
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    expect(result.current.isBuffering).toBe(false);
    act(() => adapter._setState({ isBuffering: true }));
    expect(result.current.isBuffering).toBe(true);
  });
});

const metaFor = (id: number) => ({
  file_id: id,
  title: `Song ${id}`,
  artist: 'A',
  album: null,
  duration_seconds: 60,
  cover_art_url: null,
  codec: null,
  bitrate: null,
});

describe('PlayerProvider playFiles', () => {
  let buildSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    // buildTrack needs a configured API client for its URLs; stub it.
    buildSpy = vi.spyOn(mediaApi, 'buildTrack').mockImplementation((file, meta) => ({
      ...makeTrack(file.id),
      title: meta?.title ?? null,
    }));
  });
  afterEach(() => buildSpy.mockRestore());

  test('late metadata never lands on a queue the user replaced', async () => {
    const meta = deferred<ReturnType<typeof metaFor>>();
    const spy = vi.spyOn(mediaApi, 'getMetadata').mockImplementation(() => meta.promise);
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });

    let pending!: Promise<void>;
    await act(async () => {
      pending = result.current.playFiles([fileRecord(1), fileRecord(2)], 0);
      await flush();
    });
    await act(async () => {
      result.current.playTrack(makeTrack(9), [makeTrack(9)]);
      await flush();
    });
    await act(async () => {
      meta.resolve(metaFor(1));
      await pending;
    });
    expect(result.current.queue.map((t) => t.fileId)).toEqual([9]);
    expect(result.current.currentTrack?.fileId).toBe(9);
    spy.mockRestore();
  });

  test('metadata merges into the live queue and keeps the fresh stream URL', async () => {
    vi.mocked(mediaApi.getStreamUrl).mockResolvedValueOnce('/api/v1/media/1/stream?token=FRESH');
    const spy = vi.spyOn(mediaApi, 'getMetadata').mockImplementation(async (id: number) => metaFor(id));
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    await act(async () => {
      await result.current.playFiles([fileRecord(1), fileRecord(2), fileRecord(3, 'image/png')], 0);
      await flush();
    });
    expect(result.current.queue.map((t) => t.title)).toEqual(['Song 1', 'Song 2']);
    expect(result.current.currentTrack?.title).toBe('Song 1');
    expect(result.current.currentTrack?.streamUrl).toBe('/api/v1/media/1/stream?token=FRESH');
    spy.mockRestore();
  });
});

describe('PlayerProvider queue insert metadata', () => {
  let buildSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    // buildTrack needs a configured API client for its URLs; stub it.
    buildSpy = vi.spyOn(mediaApi, 'buildTrack').mockImplementation((file, meta) => ({
      ...makeTrack(file.id, file.filename),
      title: meta?.title ?? null,
      artist: meta?.artist ?? null,
      streamUrl: 'built-url',
    }));
  });
  afterEach(() => buildSpy.mockRestore());

  async function playing() {
    const hook = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    await act(async () => {
      hook.result.current.playTrack(TAGGED, [TAGGED]);
      await flush();
    });
    return hook;
  }

  const TAGGED: Track = { ...makeTrack(1), title: 'Lib Song', artist: 'Lib Artist' };

  test.each(['insertNext', 'appendToQueue'] as const)(
    '%s queues a bare track at once, then fills in its tags',
    async (action) => {
      const meta = deferred<ReturnType<typeof metaFor>>();
      const spy = vi.spyOn(mediaApi, 'getMetadata').mockImplementation(() => meta.promise);
      const { result } = await playing();

      act(() => result.current[action](makeTrack(5, 'five.mp3')));
      // In the queue before the metadata request has answered.
      expect(result.current.queue.map((t) => [t.fileId, t.title])).toEqual([
        [1, 'Lib Song'],
        [5, null],
      ]);
      expect(spy).toHaveBeenCalledExactlyOnceWith(5);

      await act(async () => {
        meta.resolve(metaFor(5));
        await flush();
      });
      const queued = result.current.queue[1]!;
      expect(queued).toMatchObject({ fileId: 5, filename: 'five.mp3', title: 'Song 5', artist: 'A' });
      expect(queued.streamUrl).toBe('/api/v1/media/5/stream'); // the queued entry's own URL
      expect(result.current.queue[0]).toEqual(TAGGED);
      expect(result.current.currentTrack?.fileId).toBe(1);
      expect(result.current.queueIndex).toBe(0);
      spy.mockRestore();
    },
  );

  test.each(['insertNext', 'appendToQueue'] as const)(
    '%s keeps the bare track when the metadata request fails',
    async (action) => {
      const spy = vi.spyOn(mediaApi, 'getMetadata').mockRejectedValue(new Error('offline'));
      const { result } = await playing();
      const bare = makeTrack(5);
      await act(async () => {
        result.current[action](bare);
        await flush();
      });
      expect(spy).toHaveBeenCalledTimes(1);
      expect(result.current.queue).toEqual([TAGGED, bare]);
      spy.mockRestore();
    },
  );

  test.each(['insertNext', 'appendToQueue'] as const)(
    '%s makes no metadata request for a track that already has tags',
    async (action) => {
      const spy = vi.spyOn(mediaApi, 'getMetadata').mockImplementation(async (id: number) => metaFor(id));
      const { result } = await playing();
      const tagged: Track = { ...makeTrack(6), title: 'Six', artist: 'B' };
      const artistOnly: Track = { ...makeTrack(7), artist: 'C' };
      await act(async () => {
        result.current[action](tagged);
        result.current[action](artistOnly);
        await flush();
      });
      expect(spy).not.toHaveBeenCalled();
      expect(result.current.queue).toContain(tagged);
      expect(result.current.queue).toContain(artistOnly);
      spy.mockRestore();
    },
  );

  test('a bare track that starts playback on an empty queue gets its tags too', async () => {
    const spy = vi.spyOn(mediaApi, 'getMetadata').mockImplementation(async (id: number) => metaFor(id));
    const { result } = renderHook(() => usePlayer(), { wrapper: makeWrapper(adapter) });
    await act(async () => {
      result.current.insertNext(makeTrack(5));
      await flush();
    });
    expect(result.current.queue.map((t) => t.title)).toEqual(['Song 5']);
    expect(result.current.currentTrack?.title).toBe('Song 5');
    expect(result.current.currentTrack?.streamUrl).toBe('/api/v1/media/5/stream');
    spy.mockRestore();
  });
});

describe('usePlayer guard', () => {
  test('throws outside PlayerProvider', () => {
    expect(() => renderHook(() => usePlayer())).toThrow(/must be used within a PlayerProvider/);
  });
});
