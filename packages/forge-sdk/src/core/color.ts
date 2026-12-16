/** Small hex colour helpers for the deck visualizers (web and mobile). No DOM. */

/**
 * `#rgb`, `#rgba`, `#rrggbb` or `#rrggbbaa` (leading `#` optional) → [r, g, b].
 * The alpha digit(s) are ignored. Anything else (wrong length, non-hex) gives black.
 */
export function hexToRgb(hex: string): [number, number, number] {
  let c = hex.trim().replace(/^#/, '');
  if (c.length === 3 || c.length === 4) c = c.slice(0, 3).replace(/./g, (x) => x + x);
  else if (c.length === 8) c = c.slice(0, 6);
  if (c.length !== 6 || !/^[0-9a-f]{6}$/i.test(c)) return [0, 0, 0];
  const v = Number.parseInt(c, 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

function clamp01(v: number): number {
  return v > 1 ? 1 : v > 0 ? v : 0;
}

function toHex(rgb: readonly number[]): string {
  return '#' + rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
}

/** Darken a hex colour toward black by `amount` (0–1); returns `#rrggbb`. */
export function darkenHex(hex: string, amount: number): string {
  const k = 1 - clamp01(amount);
  return toHex(hexToRgb(hex).map((v) => v * k));
}

/** Blend two hex colours (t = 0 → a, t = 1 → b); returns `#rrggbb`. */
export function mixHex(a: string, b: string, t: number): string {
  const x = hexToRgb(a);
  const y = hexToRgb(b);
  const k = clamp01(t);
  return toHex(x.map((v, i) => v + (y[i]! - v) * k));
}
