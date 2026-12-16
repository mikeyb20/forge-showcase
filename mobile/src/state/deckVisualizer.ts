import { mixHex } from '@forge/sdk';

/**
 * Pure maths for the phone Forge Deck visualizer (NowPlaying). No React, no RN:
 * band upsampling, bar/peak fall, playback-position extrapolation, deck mode
 * parsing and the LCD colour helpers. The component only wires these to a
 * frame loop and Reanimated shared values.
 */

export type DeckMode = 'bars' | 'ring';
export const DECK_MODES: readonly DeckMode[] = ['bars', 'ring'];
export const DEFAULT_DECK_MODE: DeckMode = 'bars';

export function parseDeckMode(raw: unknown): DeckMode {
  return raw === 'bars' || raw === 'ring' ? raw : DEFAULT_DECK_MODE;
}

export function nextDeckMode(mode: DeckMode): DeckMode {
  const i = DECK_MODES.indexOf(mode);
  return DECK_MODES[(i + 1) % DECK_MODES.length]!;
}

/** Bars drawn in "bars" mode, and spokes in "ring" mode (the 16 server bands are interpolated up to this). */
export const DECK_BAR_COUNT = 32;

/** Frame interval for the JS loop: ~30 fps normally, a calmer ~12 fps with reduced motion. */
export function deckFrameIntervalMs(reducedMotion: boolean): number {
  return reducedMotion ? 1000 / 12 : 1000 / 30;
}

export interface DeckFrameLoopOptions {
  /** Wait before the next tick (ms); read every tick so reduced motion applies live. */
  interval: () => number;
  /**
   * One frame. `dtSec` is the time since the previous tick (capped at 0.25 s).
   * Return false to stop the loop (nothing left to animate).
   */
  tick: (now: number, dtSec: number) => boolean;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface DeckFrameLoop {
  /** Start ticking if not already running. */
  start(): void;
  /** Stop and cancel the pending tick. */
  stop(): void;
  readonly running: boolean;
}

/**
 * Timer-driven frame loop at the deck's own rate. Unlike a throttled
 * requestAnimationFrame loop, JS is woken only when a frame is actually drawn
 * (~30 fps, ~12 fps with reduced motion), not on every display refresh.
 */
export function createDeckFrameLoop(opts: DeckFrameLoopOptions): DeckFrameLoop {
  const clock = opts.now ?? (() => globalThis.performance?.now?.() ?? Date.now());
  const setTimer = opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer =
    opts.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let running = false;
  let handle: unknown = null;
  let last = 0;

  const run = () => {
    handle = null;
    if (!running) return;
    const t = clock();
    const dt = Math.min(0.25, Math.max(0, (t - last) / 1000));
    last = t;
    if (!opts.tick(t, dt)) {
      running = false;
      return;
    }
    if (running) handle = setTimer(run, opts.interval());
  };

  return {
    start() {
      if (running) return;
      running = true;
      last = clock();
      handle = setTimer(run, opts.interval());
    },
    stop() {
      running = false;
      if (handle !== null) clearTimer(handle);
      handle = null;
    },
    get running() {
      return running;
    },
  };
}

/**
 * Levels then peaks in one plain array (`[0, n)` levels, `[n, 2n)` peaks) for the
 * one shared value the bars read. A fresh array per drawn frame is required:
 * react-native-worklets caches the UI-thread copy of an object by identity (and
 * freezes it in dev), so writing the same array again would show a stale frame.
 * One small array per frame replaces the previous two.
 */
export function packDeckFrame(levels: ArrayLike<number>, peaks: ArrayLike<number>): number[] {
  const n = levels.length;
  const out = new Array<number>(n * 2);
  for (let i = 0; i < n; i++) {
    out[i] = levels[i]!;
    out[n + i] = i < peaks.length ? peaks[i]! : 0;
  }
  return out;
}

/**
 * Linearly resample `bands` (low → high) onto `n` bars. The first and last bar
 * land exactly on the first and last band. Writes into `out` when it fits.
 */
export function upsampleBands(bands: ArrayLike<number>, n: number, out?: Float32Array): Float32Array {
  const res = out && out.length === n ? out : new Float32Array(n);
  const m = bands.length;
  if (m === 0 || n === 0) {
    res.fill(0);
    return res;
  }
  if (m === 1 || n === 1) {
    res.fill(clamp01(bands[0]!));
    return res;
  }
  const scale = (m - 1) / (n - 1);
  for (let i = 0; i < n; i++) {
    const pos = i * scale;
    const a = Math.floor(pos);
    const b = Math.min(a + 1, m - 1);
    const t = pos - a;
    res[i] = clamp01(bands[a]! * (1 - t) + bands[b]! * t);
  }
  return res;
}

/** Bars rise instantly and fall at this rate (full height per second). */
export const BAR_FALL_PER_SEC = 2.4;
/** Peak caps fall slower than the bars so they visibly hang. */
export const PEAK_FALL_PER_SEC = 0.55;

/**
 * Advance displayed levels toward `target`: instant attack, linear release
 * (`fallPerSec` × `dtSec`). Mutates and returns `levels`.
 */
export function stepLevels(
  levels: Float32Array,
  target: ArrayLike<number>,
  dtSec: number,
  fallPerSec: number = BAR_FALL_PER_SEC,
): Float32Array {
  const drop = Math.max(0, dtSec) * fallPerSec;
  for (let i = 0; i < levels.length; i++) {
    const want = i < target.length ? clamp01(target[i]!) : 0;
    const fallen = levels[i]! - drop;
    levels[i] = want >= fallen ? want : Math.max(0, fallen);
  }
  return levels;
}

/** Peak caps: jump up with the bar, otherwise fall at `fallPerSec`. Mutates `peaks`. */
export function stepPeaks(
  peaks: Float32Array,
  levels: ArrayLike<number>,
  dtSec: number,
  fallPerSec: number = PEAK_FALL_PER_SEC,
): Float32Array {
  const drop = Math.max(0, dtSec) * fallPerSec;
  for (let i = 0; i < peaks.length; i++) {
    const lvl = i < levels.length ? levels[i]! : 0;
    peaks[i] = Math.max(lvl, peaks[i]! - drop, 0);
  }
  return peaks;
}

/** True when nothing is left to animate (every level and peak is at ~zero). */
export function isSettled(...arrays: ArrayLike<number>[]): boolean {
  for (const arr of arrays) {
    for (let i = 0; i < arr.length; i++) if (arr[i]! > 0.002) return false;
  }
  return true;
}

/**
 * Idle shimmer while the visual track loads: a slow low wave across the bars so
 * the screen reads as "warming up" rather than broken.
 */
export function idleShimmer(n: number, seconds: number, out?: Float32Array): Float32Array {
  const res = out && out.length === n ? out : new Float32Array(n);
  for (let i = 0; i < n; i++) {
    res[i] = 0.06 + 0.04 * Math.sin(seconds * 2.2 - i * 0.45);
  }
  return res;
}

// --- Playback position extrapolation -------------------------------------------------

/**
 * The player reports `currentTime` coarsely (expo-audio every ~250 ms), so the
 * visualizer keeps an anchor — the last report and when it arrived — and
 * extrapolates between reports while playing.
 */
export interface PositionAnchor {
  /** Last reported playback position (s). */
  time: number;
  /** Clock reading (ms) when that report was taken in. */
  at: number;
  playing: boolean;
}

/** How far past the last report we're willing to extrapolate (covers a stalled stream). */
export const MAX_EXTRAPOLATION_SEC = 1;

/**
 * Take in a player report. A new anchor is made only when the reported time or
 * the play state actually changed; a re-render with the same report keeps the
 * old anchor so extrapolation keeps moving forward. A seek is just a report with
 * a different time, so it resyncs immediately.
 */
export function syncAnchor(
  prev: PositionAnchor | null,
  reportedTime: number,
  playing: boolean,
  now: number,
): PositionAnchor {
  const time = Number.isFinite(reportedTime) && reportedTime > 0 ? reportedTime : 0;
  if (prev && prev.time === time && prev.playing === playing) return prev;
  return { time, at: now, playing };
}

/** Estimated playback position (s) at clock reading `now`, clamped to `duration` when known. */
export function extrapolatePosition(anchor: PositionAnchor, now: number, duration = 0): number {
  let pos = anchor.time;
  if (anchor.playing) {
    const lead = Math.max(0, (now - anchor.at) / 1000);
    pos += Math.min(lead, MAX_EXTRAPOLATION_SEC);
  }
  if (duration > 0 && pos > duration) pos = duration;
  return pos;
}

/** Elapsed clock for the deck screen: m:ss, or h:mm:ss past an hour. */
export function formatDeckClock(seconds: number): string {
  const s = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${String(m).padStart(2, '0')}:${sec}`;
}

// --- Colours (hex helpers live in @forge/sdk, shared with the web deck) -------------

/** Per-bar colours sweeping accent → accentSecondary across the screen. */
export function barGradient(a: string, b: string, n: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push(mixHex(a, b, n > 1 ? i / (n - 1) : 0));
  return out;
}

function clamp01(v: number): number {
  return v > 1 ? 1 : v > 0 ? v : 0;
}
