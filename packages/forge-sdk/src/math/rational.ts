// packages/forge-sdk/src/math/rational.ts
// Exact rationals on BigInt for the symbolic layer (M-35, AC-168). Always reduced, with a
// positive denominator. Sizes are capped so one line cannot build a number with millions of
// digits; past the cap callers keep the expression unevaluated or fall back to decimals.

import { MathError } from './errors';

export interface Q {
  readonly n: bigint;
  readonly d: bigint;
}

/** Largest numerator or denominator, in bits, a rational may reach. */
export const Q_MAX_BITS = 20_000;

function babs(x: bigint): bigint {
  return x < 0n ? -x : x;
}

export function bgcd(a: bigint, b: bigint): bigint {
  a = babs(a);
  b = babs(b);
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

function bits(x: bigint): number {
  return babs(x).toString(2).length;
}

export function q(n: bigint | number, d: bigint | number = 1n): Q {
  let nn = BigInt(n);
  let dd = BigInt(d);
  if (dd === 0n) throw new MathError('DivideByZero', 'Cannot divide by 0');
  if (dd < 0n) {
    nn = -nn;
    dd = -dd;
  }
  const g = bgcd(nn, dd);
  if (g > 1n) {
    nn /= g;
    dd /= g;
  }
  if (bits(nn) > Q_MAX_BITS || bits(dd) > Q_MAX_BITS) throw new MathError('Overflow', 'Number too large to keep exact');
  return { n: nn, d: dd };
}

export const Q0: Q = { n: 0n, d: 1n };
export const Q1: Q = { n: 1n, d: 1n };
export const QM1: Q = { n: -1n, d: 1n };

export const qAdd = (a: Q, b: Q): Q => q(a.n * b.d + b.n * a.d, a.d * b.d);
export const qSub = (a: Q, b: Q): Q => q(a.n * b.d - b.n * a.d, a.d * b.d);
export const qMul = (a: Q, b: Q): Q => q(a.n * b.n, a.d * b.d);
export const qDiv = (a: Q, b: Q): Q => q(a.n * b.d, a.d * b.n);
export const qNeg = (a: Q): Q => ({ n: -a.n, d: a.d });
export const qIsZero = (a: Q): boolean => a.n === 0n;
export const qIsOne = (a: Q): boolean => a.n === 1n && a.d === 1n;
export const qIsInt = (a: Q): boolean => a.d === 1n;
export const qEq = (a: Q, b: Q): boolean => a.n === b.n && a.d === b.d;
export const qSign = (a: Q): number => (a.n < 0n ? -1 : a.n > 0n ? 1 : 0);
export const qAbs = (a: Q): Q => (a.n < 0n ? qNeg(a) : a);

export function qCmp(a: Q, b: Q): number {
  const x = a.n * b.d - b.n * a.d;
  return x < 0n ? -1 : x > 0n ? 1 : 0;
}

/** a^k for a whole k; throws Overflow past the size cap. */
export function qPowInt(a: Q, k: bigint): Q {
  if (k === 0n) return Q1;
  if (k < 0n) {
    if (a.n === 0n) throw new MathError('DivideByZero', 'Cannot divide by 0');
    return qPowInt(q(a.d, a.n), -k);
  }
  const est = Number(k) * Math.max(bits(a.n), bits(a.d));
  if (est > Q_MAX_BITS + 64) throw new MathError('Overflow', 'Number too large to keep exact');
  return q(a.n ** k, a.d ** k);
}

/** The exact value of a decimal written by JS (String(0.1) = "0.1" → 1/10). */
export function qFromNumber(x: number): Q {
  if (!Number.isFinite(x)) throw new MathError('Domain', 'Not a finite number');
  if (Number.isInteger(x) && Math.abs(x) <= Number.MAX_SAFE_INTEGER) return q(x);
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(String(x));
  if (!m) throw new MathError('Domain', 'Not a finite number');
  const frac = m[3] ?? '';
  const exp = Number(m[4] ?? '0') - frac.length;
  let n = BigInt(m[2]! + frac);
  if (m[1] === '-') n = -n;
  return exp >= 0 ? q(n * 10n ** BigInt(exp)) : q(n, 10n ** BigInt(-exp));
}

/**
 * A stored double as a rational: the simplest fraction with denominator up to 10^6 that
 * rounds to exactly this double (1/3 stored as 0.333… comes back as 1/3), else its decimal.
 */
export function qFromStored(x: number): Q {
  if (!Number.isFinite(x)) throw new MathError('Domain', 'Not a finite number');
  if (Number.isInteger(x)) return qFromNumber(x);
  // Continued fraction convergents.
  let h0 = 0n, h1 = 1n, k0 = 1n, k1 = 0n;
  let v = Math.abs(x);
  for (let i = 0; i < 40; i++) {
    const a = Math.floor(v);
    const ab = BigInt(a);
    [h0, h1] = [h1, ab * h1 + h0];
    [k0, k1] = [k1, ab * k1 + k0];
    if (k1 > 1_000_000n) break;
    if (Number(h1) / Number(k1) === Math.abs(x)) return q(x < 0 ? -h1 : h1, k1);
    const r = v - a;
    if (r === 0) break;
    v = 1 / r;
  }
  return qFromNumber(x);
}

export function qToNumber(a: Q): number {
  const n = Number(a.n);
  const d = Number(a.d);
  if (Number.isFinite(n) && Number.isFinite(d)) return n / d;
  // Very large parts: drop the same number of low bits from both.
  const shift = BigInt(Math.max(bits(a.n), bits(a.d)) - 1000);
  return Number(a.n >> shift) / Number(a.d >> shift);
}

export function qToString(a: Q): string {
  return a.d === 1n ? a.n.toString() : `${a.n.toString()}/${a.d.toString()}`;
}

/** Whole-number k-th root of a non-negative x when exact, else null. */
export function bigRoot(x: bigint, k: number): bigint | null {
  if (x < 0n) return null;
  if (x < 2n) return x;
  let r = BigInt(Math.round(Number(x) ** (1 / k)));
  if (!Number.isFinite(Number(x))) {
    // Newton from a power of two above the root.
    r = 1n << BigInt(Math.ceil(bits(x) / k));
    for (let i = 0; i < 2000; i++) {
      const next = ((BigInt(k) - 1n) * r + x / r ** BigInt(k - 1)) / BigInt(k);
      if (next >= r) break;
      r = next;
    }
  }
  for (const c of [r - 1n, r, r + 1n]) if (c >= 0n && c ** BigInt(k) === x) return c;
  return null;
}

/**
 * x = outside^k · inside with the largest whole `outside` found by trial division up to 10^5
 * (√72 = 6√2). What is left unfactored stays inside, so the answer is always exact.
 */
export function extractRoot(x: bigint, k: number): { outside: bigint; inside: bigint } {
  let outside = 1n;
  let inside = x;
  const whole = bigRoot(inside, k);
  if (whole !== null) return { outside: whole, inside: 1n };
  const kk = BigInt(k);
  for (let p = 2n; p <= 100_000n && p * p <= inside; p += p === 2n ? 1n : 2n) {
    const pk = p ** kk;
    while (inside % pk === 0n) {
      inside /= pk;
      outside *= p;
    }
  }
  return { outside, inside };
}
