import { beforeEach, describe, expect, test, vi } from 'vitest';

type StatusListener = (status: Record<string, unknown>) => void;

const player = {
  listener: null as StatusListener | null,
  volume: 1,
  muted: false,
  addListener: vi.fn((_: string, cb: StatusListener) => {
    player.listener = cb;
    return { remove: vi.fn() };
  }),
  replace: vi.fn(),
  play: vi.fn(),
  pause: vi.fn(),
  seekTo: vi.fn(async () => {}),
  setActiveForLockScreen: vi.fn(),
  updateLockScreenMetadata: vi.fn(),
  clearLockScreenControls: vi.fn(),
  remove: vi.fn(),
};

vi.mock('expo-audio', () => ({
  createAudioPlayer: vi.fn(() => player),
  setAudioModeAsync: vi.fn(async () => {}),
}));

import { ExpoAudioPlayerAdapter } from './ExpoAudioPlayerAdapter.ts';

function status(patch: Record<string, unknown>) {
  player.listener?.({
    playing: false,
    currentTime: 0,
    duration: 0,
    didJustFinish: false,
    isBuffering: false,
    isLoaded: true,
    playbackState: 'ready',
    reasonForWaitingToPlay: '',
    ...patch,
  });
}

const meta = (fileId: number, title: string) => ({
  fileId,
  title,
  artist: 'Artist',
  album: null,
  coverArtUrl: null,
  durationSeconds: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  player.volume = 1;
  player.muted = false;
});

describe('ExpoAudioPlayerAdapter', () => {
  test('volume changes while muted still apply, so unmute restores them', () => {
    const a = new ExpoAudioPlayerAdapter();
    a.setMuted(true);
    a.setVolume(0.3);
    expect(player.volume).toBe(0.3);
    a.setMuted(false);
    expect(player.muted).toBe(false);
    expect(a.getState().volume).toBe(0.3);
  });

  test('crossfade fallback keeps lock-screen metadata for the new track', async () => {
    const a = new ExpoAudioPlayerAdapter();
    a.load('/a', meta(1, 'First'));
    await a.play();
    a.startCrossfade('/b', 6, meta(2, 'Second'));
    expect(player.replace).toHaveBeenLastCalledWith({ uri: '/b' });
    expect(player.updateLockScreenMetadata).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: 'Second' }),
    );
  });

  test('a failure on the next track is reported even if the previous one failed', () => {
    const a = new ExpoAudioPlayerAdapter();
    const errors: unknown[] = [];
    a.onError((e) => errors.push(e));
    a.load('/a');
    status({ playbackState: 'failed' });
    expect(errors).toHaveLength(1);

    a.load('/b'); // user skips without the first one ever recovering
    status({ playbackState: 'failed' });
    expect(errors).toHaveLength(2);
  });

  test('reports buffering while a requested track is still loading', async () => {
    const a = new ExpoAudioPlayerAdapter();
    a.load('/a');
    await a.play();
    status({ isLoaded: false });
    expect(a.getState().isBuffering).toBe(true);
    status({ isLoaded: true, playing: true });
    expect(a.getState().isBuffering).toBe(false);
    status({ isBuffering: true, playing: true });
    expect(a.getState().isBuffering).toBe(true);
    a.pause();
    status({ isLoaded: false });
    expect(a.getState().isBuffering).toBe(false);
  });

  test('play on a finished track starts it again from the top (P1)', async () => {
    const a = new ExpoAudioPlayerAdapter();
    a.load('/a', meta(1, 'Last'));
    await a.play();
    status({ didJustFinish: true, duration: 25, currentTime: 25 });
    player.seekTo.mockClear();
    player.play.mockClear();
    await a.play();
    expect(player.seekTo).toHaveBeenCalledWith(0);
    expect(player.seekTo.mock.invocationCallOrder[0]).toBeLessThan(
      player.play.mock.invocationCallOrder[0],
    );
  });

  test('play mid-track does not seek', async () => {
    const a = new ExpoAudioPlayerAdapter();
    a.load('/a', meta(1, 'Song'));
    status({ didJustFinish: false, duration: 60, currentTime: 12 });
    await a.play();
    expect(player.seekTo).not.toHaveBeenCalled();
  });

  test('ended fires on didJustFinish and duration is never NaN', () => {
    const a = new ExpoAudioPlayerAdapter();
    const ended = vi.fn();
    a.onEnded(ended);
    status({ duration: NaN });
    expect(a.getState().duration).toBe(0);
    status({ didJustFinish: true, duration: 120, currentTime: 120 });
    expect(ended).toHaveBeenCalledTimes(1);
    expect(a.getState().duration).toBe(120);
  });

  test('ended fires once per finish even when expo-audio repeats didJustFinish', () => {
    const a = new ExpoAudioPlayerAdapter();
    const ended = vi.fn();
    a.onEnded(ended);
    status({ didJustFinish: true, duration: 40, currentTime: 40 });
    status({ didJustFinish: true, duration: 40, currentTime: 40 });
    status({ didJustFinish: true, duration: 40, currentTime: 40 });
    expect(ended).toHaveBeenCalledTimes(1);
    // Next track loads and plays, then finishes: fires again.
    status({ didJustFinish: false, duration: 35, currentTime: 0, playing: true });
    status({ didJustFinish: true, duration: 35, currentTime: 35 });
    expect(ended).toHaveBeenCalledTimes(2);
  });
});
