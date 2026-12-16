import { describe, expect, it } from 'vitest';
import { VISUAL_TRACK_VERSION, base64ToBytes, decodeVisualTrack, visualFrameAt } from './visualTrack.ts';
import type { VisualTrackResponse } from '../types/media.ts';

// Reference encoder (no Buffer/btoa so the SDK's no-DOM, no-Node typecheck passes).
function b64(bytes: number[]): string {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let s = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const [a, b, c] = [bytes[i]!, bytes[i + 1], bytes[i + 2]];
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    s += A[(n >> 18) & 63]! + A[(n >> 12) & 63]!;
    s += b === undefined ? '=' : A[(n >> 6) & 63]!;
    s += c === undefined ? '=' : A[n & 63]!;
  }
  return s;
}

function resp(over: Partial<VisualTrackResponse> = {}): VisualTrackResponse {
  return {
    file_id: 1,
    version: VISUAL_TRACK_VERSION,
    fps: 10,
    bands: 2,
    frame_count: 3,
    duration_seconds: 0.3,
    frames: b64([0, 255, 255, 0, 51, 102]),
    ...over,
  };
}

describe('base64ToBytes', () => {
  it('round-trips every padding length', () => {
    for (const bytes of [[], [1], [1, 2], [1, 2, 3], [0, 255, 128, 7, 9]]) {
      expect(Array.from(base64ToBytes(b64(bytes)))).toEqual(bytes);
    }
  });

  it('decodes long inputs exactly', () => {
    const bytes = Array.from({ length: 3000 }, (_, i) => (i * 37) % 256);
    expect(Array.from(base64ToBytes(b64(bytes)))).toEqual(bytes);
  });

  it('skips whitespace and rejects junk', () => {
    expect(Array.from(base64ToBytes(' AQI\nD '))).toEqual([1, 2, 3]);
    expect(() => base64ToBytes('AQ*D')).toThrow();
  });
});

describe('decodeVisualTrack', () => {
  it('decodes a valid response', () => {
    const t = decodeVisualTrack(resp())!;
    expect(t).toMatchObject({ fps: 10, bands: 2, frameCount: 3 });
    expect(Array.from(t.data)).toEqual([0, 255, 255, 0, 51, 102]);
  });

  it('rejects unknown versions, bad headers, size mismatches and bad base64', () => {
    expect(decodeVisualTrack(resp({ version: 2 }))).toBeNull();
    expect(decodeVisualTrack(resp({ fps: 0 }))).toBeNull();
    expect(decodeVisualTrack(resp({ frame_count: 4 }))).toBeNull();
    expect(decodeVisualTrack(resp({ frames: '%%%' }))).toBeNull();
  });

  it('rejects non-integer and out-of-range headers even when the sizes line up', () => {
    // 6 bytes of payload: frame_count × bands = 6 for each of these, yet all are invalid.
    expect(decodeVisualTrack(resp({ bands: 1.5, frame_count: 4 }))).toBeNull();
    expect(decodeVisualTrack(resp({ bands: 0.5, frame_count: 12 }))).toBeNull();
    expect(decodeVisualTrack(resp({ fps: 10.5 }))).toBeNull();
    expect(decodeVisualTrack(resp({ fps: 241 }))).toBeNull();
    expect(decodeVisualTrack(resp({ fps: -10 }))).toBeNull();
    expect(decodeVisualTrack(resp({ bands: 257, frame_count: 0, frames: '' }))).toBeNull();
    expect(decodeVisualTrack(resp({ bands: 0, frame_count: 0, frames: '' }))).toBeNull();
    expect(decodeVisualTrack(resp({ frame_count: -1 }))).toBeNull();
    expect(decodeVisualTrack(resp({ bands: Number.NaN }))).toBeNull();
  });

  it('accepts the edges of the valid ranges', () => {
    expect(decodeVisualTrack(resp({ bands: 1, frame_count: 6 }))).toMatchObject({ bands: 1, frameCount: 6 });
    expect(decodeVisualTrack(resp({ bands: 256, frame_count: 0, frames: '' }))).toMatchObject({ frameCount: 0 });
    expect(decodeVisualTrack(resp({ fps: 240 }))).not.toBeNull();
    expect(decodeVisualTrack(resp({ fps: 1 }))).not.toBeNull();
  });

  it('rejects untrusted bodies of the wrong shape', () => {
    expect(decodeVisualTrack(null)).toBeNull();
    expect(decodeVisualTrack('x')).toBeNull();
    expect(decodeVisualTrack({ ...resp(), frames: 42 })).toBeNull();
    expect(decodeVisualTrack({ ...resp(), bands: '2' })).toBeNull();
  });

  it('rejects a payload too short for its header before decoding it', () => {
    expect(decodeVisualTrack(resp({ frame_count: 1000 }))).toBeNull();
  });
});

describe('visualFrameAt', () => {
  const t = decodeVisualTrack(resp())!;

  it('returns exact frames on frame boundaries', () => {
    expect(Array.from(visualFrameAt(t, 0))).toEqual([0, 1]);
    expect(Array.from(visualFrameAt(t, 0.1))).toEqual([1, 0]);
  });

  it('blends between frames', () => {
    const [lo, hi] = Array.from(visualFrameAt(t, 0.05));
    expect(lo).toBeCloseTo(0.5);
    expect(hi).toBeCloseTo(0.5);
  });

  it('is silent outside the track and for bad times', () => {
    expect(Array.from(visualFrameAt(t, -1))).toEqual([0, 0]);
    expect(Array.from(visualFrameAt(t, 5))).toEqual([0, 0]);
    expect(Array.from(visualFrameAt(t, Number.NaN))).toEqual([0, 0]);
  });

  it('reuses the output buffer', () => {
    const out = new Float32Array(2);
    expect(visualFrameAt(t, 0, out)).toBe(out);
  });
});
