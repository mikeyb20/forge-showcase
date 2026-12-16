import { hexToRgb } from '@forge/sdk';

/** Pure helpers for turning analyser data into drawable values. No DOM, no Web Audio. */

const LOW_HZ = 40;
const HIGH_HZ = 16000;

/**
 * Collapse FFT magnitude bins (0–255) into `n` log-spaced bands between 40 Hz and
 * 16 kHz, so bass doesn't take up the left half of the display. Each band is the
 * peak bin in its range, shaped with a 1.6 power curve, scaled by `sensitivity`,
 * and clamped to 0–1. `out` is reused when it has the right length.
 */
export function logBands(
  freq: Uint8Array | null,
  sampleRate: number,
  n: number,
  sensitivity: number,
  out?: Float32Array,
): Float32Array {
  const res = out && out.length === n ? out : new Float32Array(n);
  if (!freq || freq.length === 0 || n <= 0) {
    res.fill(0);
    return res;
  }
  const nyquist = sampleRate / 2;
  const len = freq.length;
  const ratio = HIGH_HZ / LOW_HZ;
  for (let i = 0; i < n; i++) {
    const lo = LOW_HZ * Math.pow(ratio, i / n);
    const hi = LOW_HZ * Math.pow(ratio, (i + 1) / n);
    const a = Math.floor((lo / nyquist) * len);
    const b = Math.max(a + 1, Math.ceil((hi / nyquist) * len));
    let m = 0;
    for (let k = a; k < b && k < len; k++) if (freq[k]! > m) m = freq[k]!;
    res[i] = Math.min(1, Math.pow(m / 255, 1.6) * sensitivity);
  }
  return res;
}

/** Mean of the first `count` values (used for the bass "kick"). */
export function average(values: ArrayLike<number>, count: number): number {
  const n = Math.min(count, values.length);
  if (n <= 0) return 0;
  let s = 0;
  for (let i = 0; i < n; i++) s += values[i]!;
  return s / n;
}

/** Blend two hex colours by `t` (0 = a, 1 = b) and return an `rgba()` string. */
export function mixRgba(a: string, b: string, t: number, alpha: number): string {
  const x = hexToRgb(a);
  const y = hexToRgb(b);
  const k = Math.min(1, Math.max(0, t));
  const rgb = x.map((v, i) => Math.round(v + (y[i]! - v) * k));
  return `rgba(${rgb.join(',')},${Math.min(1, Math.max(0, alpha))})`;
}
