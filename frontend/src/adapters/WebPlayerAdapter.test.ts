import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { PlayerAdapterState } from '@forge/sdk';
import { WebPlayerAdapter } from './WebPlayerAdapter.ts';

/** Minimal HTMLAudioElement stand-in: jsdom has no media playback. */
class FakeAudio extends EventTarget {
  static created: FakeAudio[] = [];
  src = '';
  paused = true;
  muted = false;
  currentTime = 0;
  duration = NaN;
  preload = '';
  error: MediaError | null = null;
  private vol = 1;

  constructor() {
    super();
    FakeAudio.created.push(this);
  }
  get volume() {
    return this.vol;
  }
  set volume(v: number) {
    // Like a real media element: out-of-range volumes throw.
    if (!(v >= 0 && v <= 1)) throw new DOMException(`volume ${v} out of range`, 'IndexSizeError');
    this.vol = v;
    this.dispatchEvent(new Event('volumechange'));
  }
  load = vi.fn();
  play = vi.fn(async () => {
    this.paused = false;
    this.dispatchEvent(new Event('play'));
  });
  pause = vi.fn(() => {
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  });
  removeAttribute = vi.fn((name: string) => {
    if (name === 'src') this.src = '';
  });
}

let frames: FrameRequestCallback[] = [];
function runFrame(now: number) {
  const due = frames;
  frames = [];
  due.forEach((cb) => cb(now));
}

beforeEach(() => {
  FakeAudio.created = [];
  frames = [];
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frames.push(cb);
    return frames.length;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {
    frames = [];
  });
  vi.spyOn(performance, 'now').mockReturnValue(0);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function playing(adapter: WebPlayerAdapter, el: FakeAudio, url = '/a') {
  adapter.load(url);
  el.src = url;
  await adapter.play();
  el.currentTime = 190;
  el.duration = 200;
}

describe('WebPlayerAdapter crossfade', () => {
  test('pausing mid-fade stops the outgoing track and restores volume', async () => {
    const el = new FakeAudio();
    const adapter = new WebPlayerAdapter(el as unknown as HTMLAudioElement);
    adapter.setVolume(0.6);
    await playing(adapter, el);

    adapter.startCrossfade('/b', 6);
    const outgoing = FakeAudio.created.at(-1)!;
    expect(outgoing).not.toBe(el);
    expect(outgoing.src).toBe('/a');
    expect(el.src).toBe('/b');
    runFrame(3000); // halfway
    expect(el.volume).toBeCloseTo(0.3);

    adapter.pause();
    expect(outgoing.pause).toHaveBeenCalled();
    expect(el.volume).toBeCloseTo(0.6);
    expect(frames).toHaveLength(0);
  });

  test('a new load during a fade cancels it', async () => {
    const el = new FakeAudio();
    const adapter = new WebPlayerAdapter(el as unknown as HTMLAudioElement);
    await playing(adapter, el);
    adapter.startCrossfade('/b', 6);
    const outgoing = FakeAudio.created.at(-1)!;

    adapter.load('/c');
    expect(outgoing.pause).toHaveBeenCalled();
    expect(el.src).toBe('/c');
    expect(el.volume).toBe(1);
  });

  test('reports the user volume while ramping, without per-frame state events', async () => {
    const el = new FakeAudio();
    const adapter = new WebPlayerAdapter(el as unknown as HTMLAudioElement);
    adapter.setVolume(0.8);
    await playing(adapter, el);
    const states: PlayerAdapterState[] = [];
    adapter.onStateChange((s) => states.push(s));

    adapter.startCrossfade('/b', 4);
    states.length = 0;
    runFrame(1000);
    runFrame(2000);
    expect(states).toHaveLength(0);
    expect(adapter.getState().volume).toBe(0.8);

    runFrame(4000); // fade complete
    expect(el.volume).toBeCloseTo(0.8);
    expect(FakeAudio.created.at(-1)!.pause).toHaveBeenCalled();
  });

  test('a first frame stamped before the fade started does not stall it', async () => {
    const el = new FakeAudio();
    const adapter = new WebPlayerAdapter(el as unknown as HTMLAudioElement);
    adapter.setVolume(0.8);
    await playing(adapter, el);
    vi.spyOn(performance, 'now').mockReturnValue(1000);

    adapter.startCrossfade('/b', 4);
    const outgoing = FakeAudio.created.at(-1)!;
    expect(() => runFrame(995)).not.toThrow(); // frame began 5 ms before the fade
    expect(el.volume).toBe(0);
    expect(frames).toHaveLength(1); // still fading

    runFrame(3000); // halfway
    expect(el.volume).toBeCloseTo(0.4);
    runFrame(5000); // done
    expect(el.volume).toBeCloseTo(0.8);
    expect(outgoing.pause).toHaveBeenCalled();
  });

  test('falls back to a plain load when nothing is playing', () => {
    const el = new FakeAudio();
    const adapter = new WebPlayerAdapter(el as unknown as HTMLAudioElement);
    adapter.startCrossfade('/b', 6);
    expect(FakeAudio.created).toHaveLength(1); // no second element
    expect(el.src).toBe('/b');
    expect(el.play).toHaveBeenCalled();
  });
});

describe('WebPlayerAdapter buffering', () => {
  test('isBuffering is true from load until the source can play', async () => {
    const el = new FakeAudio();
    const adapter = new WebPlayerAdapter(el as unknown as HTMLAudioElement);
    adapter.load('/a');
    await adapter.play();
    expect(adapter.getState().isBuffering).toBe(true);
    el.dispatchEvent(new Event('playing'));
    expect(adapter.getState().isBuffering).toBe(false);
    el.dispatchEvent(new Event('waiting'));
    expect(adapter.getState().isBuffering).toBe(true);
    adapter.pause();
    expect(adapter.getState().isBuffering).toBe(false);
  });

  test('duration is 0 until known (never NaN or Infinity)', () => {
    const el = new FakeAudio();
    const adapter = new WebPlayerAdapter(el as unknown as HTMLAudioElement);
    expect(adapter.getState().duration).toBe(0);
    el.duration = Infinity;
    expect(adapter.getState().duration).toBe(0);
    el.duration = 61.5;
    expect(adapter.getState().duration).toBe(61.5);
  });
});
