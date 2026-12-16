// packages/forge-sdk/src/math/numtools.ts
// Number tools (AC-106): fractions, bases 2/8/16, gcd, lcm, mod, prime factors, nCr, nPr,
// random numbers. Real functions return NaN outside their domain, like functions.ts.

const isInt = Number.isInteger;

export function gcd(a: number, b: number): number {
  if (!isInt(a) || !isInt(b)) return NaN;
  a = Math.abs(a);
  b = Math.abs(b);
  while (b !== 0) [a, b] = [b, a % b];
  return a;
}

export function lcm(a: number, b: number): number {
  if (!isInt(a) || !isInt(b)) return NaN;
  if (a === 0 || b === 0) return 0;
  return Math.abs((a / gcd(a, b)) * b);
}

/** a mod b with the sign of b (as floored division): mod(-7, 3) = 2. */
export function mod(a: number, b: number): number {
  if (b === 0) return NaN;
  const r = a % b;
  if (r === 0) return 0; // never -0
  return (r < 0) !== (b < 0) ? r + b : r;
}

/** n choose r, exact for results below 2^53. */
export function nCr(n: number, r: number): number {
  if (!isInt(n) || !isInt(r) || n < 0 || r < 0 || r > n) return NaN;
  const k = Math.min(r, n - r);
  let c = 1;
  for (let i = 1; i <= k; i++) {
    // c·(n−k+i)/i is a whole number; divide first so no step passes 2^53 before the answer does.
    const g = gcd(c, i);
    c = (c / g) * ((n - k + i) / (i / g));
    if (!Number.isFinite(c)) return Infinity;
  }
  return Math.round(c);
}

/** n!/(n−r)!, permutations of r from n. */
export function nPr(n: number, r: number): number {
  if (!isInt(n) || !isInt(r) || n < 0 || r < 0 || r > n) return NaN;
  let p = 1;
  for (let i = 0; i < r; i++) {
    p *= n - i;
    if (!Number.isFinite(p)) return Infinity;
  }
  return p;
}

/** A whole number from a to b inclusive. */
export function randInt(a: number, b: number): number {
  if (!isInt(a) || !isInt(b) || b < a) return NaN;
  return a + Math.floor(Math.random() * (b - a + 1));
}

export const MAX_FACTOR = 2 ** 53;

export function isPrime(n: number): boolean {
  if (!isInt(n) || n < 2 || n > MAX_FACTOR) return false;
  if (n < 4) return true;
  if (n % 2 === 0 || n % 3 === 0) return false;
  for (let i = 5; i * i <= n; i += 6) if (n % i === 0 || n % (i + 2) === 0) return false;
  return true;
}

/** Prime factors in ascending order with repeats: 360 → [2, 2, 2, 3, 3, 5]. Null if not a whole number ≥ 2. */
export function primeFactors(n: number): number[] | null {
  if (!isInt(n) || n < 2 || n > MAX_FACTOR) return null;
  const out: number[] = [];
  for (const p of [2, 3]) {
    while (n % p === 0) {
      out.push(p);
      n /= p;
    }
  }
  for (let i = 5; i * i <= n; i += 6) {
    for (const p of [i, i + 2]) {
      while (n % p === 0) {
        out.push(p);
        n /= p;
      }
    }
  }
  if (n > 1) out.push(n);
  return out;
}

/** "2^3 × 3^2 × 5" */
export function formatFactors(factors: number[]): string {
  const counts = new Map<number, number>();
  for (const f of factors) counts.set(f, (counts.get(f) ?? 0) + 1);
  return [...counts].map(([p, k]) => (k > 1 ? `${p}^${k}` : String(p))).join(' × ');
}

export interface Fraction {
  n: number;
  d: number;
}

/**
 * The simplest fraction equal to x to 12 significant digits (continued fractions,
 * denominator up to `maxDen`, so π stays a decimal): 0.75 → 3/4, 0.333333333333 → 1/3. Null if none is that close.
 */
export function toFraction(x: number, maxDen = 100_000): Fraction | null {
  if (!Number.isFinite(x)) return null;
  if (isInt(x)) return { n: x, d: 1 };
  const sign = x < 0 ? -1 : 1;
  const v = Math.abs(x);
  const tol = Math.max(v, 1) * 5e-12;
  let [h0, h1] = [0, 1];
  let [k0, k1] = [1, 0];
  let rest = v;
  for (let i = 0; i < 64; i++) {
    const a = Math.floor(rest);
    const h2 = a * h1 + h0;
    const k2 = a * k1 + k0;
    if (k2 > maxDen) break;
    [h0, h1, k0, k1] = [h1, h2, k1, k2];
    if (Math.abs(v - h1 / k1) <= tol) return { n: sign * h1, d: k1 };
    const frac = rest - a;
    if (frac < 1e-15) break;
    rest = 1 / frac;
  }
  return null;
}

/** "3/4", "-1/3", or a whole number. */
export function formatFraction(f: Fraction): string {
  return f.d === 1 ? String(f.n) : `${f.n}/${f.d}`;
}

export type NumberBase = 2 | 8 | 16;
const PREFIX: Record<NumberBase, string> = { 2: '0b', 8: '0o', 16: '0x' };

/** A whole number in base 2, 8 or 16 with its prefix: 255 → "0xFF", −5 → "-0b101". */
export function toBase(n: number, base: NumberBase): string | null {
  if (!isInt(n) || Math.abs(n) > MAX_FACTOR) return null;
  const s = Math.abs(n).toString(base).toUpperCase();
  return `${n < 0 ? '-' : ''}${PREFIX[base]}${s}`;
}
