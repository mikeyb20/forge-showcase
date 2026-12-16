import type { VisualTrackResponse } from '../types/media.ts';

/** The only `VisualTrackResponse.version` this SDK understands. */
export const VISUAL_TRACK_VERSION = 1;

/** A decoded visual track: `data[f * bands + b]` is band `b` of frame `f`, 0–255. */
export interface VisualTrack {
  fps: number;
  bands: number;
  frameCount: number;
  data: Uint8Array;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const LOOKUP = (() => {
  const t = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64.length; i++) t[B64.charCodeAt(i)] = i;
  return t;
})();

/**
 * Standard base64 → bytes. Pure TS so it works the same on Hermes, browsers and
 * Node without platform base64 helpers. Whitespace is skipped; any other
 * character outside the alphabet throws.
 */
export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[\s=]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let buf = 0;
  let bits = 0;
  let o = 0;
  for (let i = 0; i < clean.length; i++) {
    const c = clean.charCodeAt(i);
    const v = c < 128 ? LOOKUP[c]! : -1;
    if (v < 0) throw new Error(`Invalid base64 character at ${i}`);
    buf = ((buf << 6) | v) & 0xffffff; // only the low bits are ever read
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (buf >> bits) & 0xff;
    }
  }
  return o === out.length ? out : out.slice(0, o);
}

/** Most bands a visual track may carry (the server sends 16; clients draw one bar each). */
export const VISUAL_TRACK_MAX_BANDS = 256;
/** Highest frame rate accepted (the server sends 20 fps). */
export const VISUAL_TRACK_MAX_FPS = 240;

function isIntIn(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
}

/**
 * Validate and decode a server response. The body is untrusted JSON, so every
 * header field is checked at runtime: `bands` an integer 1–256, `fps` an
 * integer 1–240, `frame_count` an integer ≥ 0, and the decoded payload exactly
 * `frame_count × bands` bytes. Returns null for an unknown version or anything
 * that fails a check, so callers fall back to the idle animation instead of
 * drawing garbage or allocating for an absurd header.
 */
export function decodeVisualTrack(resp: unknown): VisualTrack | null {
  if (!resp || typeof resp !== 'object') return null;
  const r = resp as Partial<Record<keyof VisualTrackResponse, unknown>>;
  if (r.version !== VISUAL_TRACK_VERSION) return null;
  if (
    !isIntIn(r.bands, 1, VISUAL_TRACK_MAX_BANDS) ||
    !isIntIn(r.fps, 1, VISUAL_TRACK_MAX_FPS) ||
    !isIntIn(r.frame_count, 0, Number.MAX_SAFE_INTEGER) ||
    typeof r.frames !== 'string'
  ) {
    return null;
  }
  const expected = r.frame_count * r.bands;
  // Cheap pre-check before decoding: the string can't hold enough bytes.
  if (Math.floor((r.frames.length * 3) / 4) < expected) return null;
  let data: Uint8Array;
  try {
    data = base64ToBytes(r.frames);
  } catch {
    return null;
  }
  if (data.length !== expected) return null;
  return { fps: r.fps, bands: r.bands, frameCount: r.frame_count, data };
}

/**
 * Band levels (0–1) at `seconds`, linearly blended between the two nearest frames
 * so motion stays smooth when the display runs faster than the track's fps.
 * Before the start or past the end gives silence. Writes into `out` when it has
 * the right length.
 */
export function visualFrameAt(track: VisualTrack, seconds: number, out?: Float32Array): Float32Array {
  const res = out && out.length === track.bands ? out : new Float32Array(track.bands);
  const pos = seconds * track.fps;
  if (!Number.isFinite(pos) || pos < 0 || track.frameCount === 0 || pos > track.frameCount - 1) {
    res.fill(0);
    return res;
  }
  const f0 = Math.floor(pos);
  const f1 = Math.min(f0 + 1, track.frameCount - 1);
  const t = pos - f0;
  const a = f0 * track.bands;
  const b = f1 * track.bands;
  for (let i = 0; i < track.bands; i++) {
    res[i] = (track.data[a + i]! * (1 - t) + track.data[b + i]! * t) / 255;
  }
  return res;
}
