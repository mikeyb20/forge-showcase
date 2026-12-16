// packages/forge-sdk/src/math/format.ts
// Results shown to 12 significant digits (D-44). Output is valid input again, so a history
// line can be re-used as typed: 1.5e20, 2.5e-7, 3 + 4i, -2i.

import { formatQuantity } from './units';
import type { MathScalar, MathValue } from './values';

export const MATH_DISPLAY_DIGITS = 12;

/** A real number to at most 12 significant digits, trailing zeros removed. */
export function formatReal(n: number, digits = MATH_DISPLAY_DIGITS): string {
  if (Number.isNaN(n)) return 'NaN';
  if (!Number.isFinite(n)) return n > 0 ? 'Infinity' : '-Infinity';
  const rounded = Number(n.toPrecision(digits));
  if (rounded === 0) return '0'; // also turns -0 into 0
  const abs = Math.abs(rounded);
  if (abs >= 1e12 || abs < 1e-6) {
    const [m, e] = rounded.toExponential(digits - 1).split('e');
    const mantissa = m!.includes('.') ? m!.replace(/0+$/, '').replace(/\.$/, '') : m!;
    return `${mantissa}e${Number(e)}`;
  }
  return String(rounded);
}

export interface FormatOptions {
  /** Complex numbers as "3 + 4i" (rect, default) or "5∠53.1301023542°" (polar). */
  form?: 'rect' | 'polar';
  /** Polar angle in degrees (with °) rather than radians. */
  deg?: boolean;
}

/**
 * Any engine value as text: real, complex as "a + bi" or "r∠θ", a list as "[1, 2, 3]" and a
 * matrix as "[[1, 2], [3, 4]]" (both valid input again).
 */
export function formatValue(v: MathValue, digits = MATH_DISPLAY_DIGITS, opts: FormatOptions = {}): string {
  if (typeof v === 'number') return formatReal(v, digits);
  if (v.kind === 'list') {
    // Complex items get brackets so the text parses back as the same list.
    const item = (x: MathScalar): string => {
      const t = formatValue(x, digits, opts);
      return t.includes(' ') ? `(${t})` : t; // "(3 + 4i)", but "2i" and "-i" as they are
    };
    return `[${v.items.map(item).join(', ')}]`;
  }
  if (v.kind === 'expr') return v.text;
  if (v.kind === 'quantity') return formatQuantity(v, (n) => formatReal(n, digits));
  if (v.kind === 'matrix') return `[${v.rows.map((r) => `[${r.map((x) => formatReal(x, digits)).join(', ')}]`).join(', ')}]`;
  if (opts.form === 'polar') {
    const r = Math.hypot(v.re, v.im);
    const t = Math.atan2(v.im, v.re);
    return opts.deg ? `${formatReal(r, digits)}∠${formatReal((t * 180) / Math.PI, digits)}°` : `${formatReal(r, digits)}∠${formatReal(t, digits)}`;
  }
  // A part far below the other's precision is float dust (e.g. 2 + 1e-20i): show it as 0.
  const dust = Math.max(Math.abs(v.re), Math.abs(v.im)) * 1e-14;
  const re = formatReal(Math.abs(v.re) < dust ? 0 : v.re, digits);
  const imAbs = formatReal(Math.abs(v.im) < dust ? 0 : Math.abs(v.im), digits);
  if (imAbs === '0') return re;
  const imText = imAbs === '1' ? 'i' : `${imAbs}i`;
  if (re === '0') return v.im < 0 ? `-${imText}` : imText;
  return `${re} ${v.im < 0 ? '-' : '+'} ${imText}`;
}
