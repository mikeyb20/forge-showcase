// packages/forge-sdk/src/math/values.ts
// Values the engine computes with. IEEE doubles (D-44); complex numbers as {re, im}; lists and
// real matrices (M-33) as tagged objects. The arithmetic here is on scalars; collections.ts
// lifts it to lists and matrices.

import { MathError } from './errors';
import type { MathQuantity } from './units';

export type { MathQuantity };

export interface Complex {
  readonly kind: 'complex';
  readonly re: number;
  readonly im: number;
}

/** A single number: real or complex. */
export type MathScalar = number | Complex;

/** A list of numbers, `[1, 2, 3]` (M-33). Items may be complex (polynomial roots). */
export interface MathList {
  readonly kind: 'list';
  readonly items: readonly MathScalar[];
}

/** A real matrix, `[[1, 2], [3, 4]]` (M-33): at least 1 × 1, rows of equal length. */
export interface MathMatrix {
  readonly kind: 'matrix';
  readonly rows: readonly (readonly number[])[];
}

/** A symbolic answer with free variables, e.g. diff(x^3, x) = 3x^2 (M-35). Kept as its text. */
export interface MathExpr {
  readonly kind: 'expr';
  readonly text: string;
}

/** A number with units, 5 km (M-38). */
export type MathValue = MathScalar | MathList | MathMatrix | MathExpr | MathQuantity;

export function isQuantityValue(v: MathValue): v is MathQuantity {
  return typeof v === 'object' && v.kind === 'quantity';
}

export function isExpr(v: MathValue): v is MathExpr {
  return typeof v === 'object' && v.kind === 'expr';
}

export function isScalar(v: MathValue): v is MathScalar {
  return typeof v === 'number' || v.kind === 'complex';
}

export function isList(v: MathValue): v is MathList {
  return typeof v === 'object' && v.kind === 'list';
}

export function isMatrix(v: MathValue): v is MathMatrix {
  return typeof v === 'object' && v.kind === 'matrix';
}

export function isComplex(v: MathValue): v is Complex {
  return typeof v === 'object' && v.kind === 'complex';
}

/** A complex value, collapsed to a plain number when the imaginary part is exactly 0. */
export function complex(re: number, im: number): MathScalar {
  return im === 0 ? re : { kind: 'complex', re, im };
}

function parts(v: MathScalar): [number, number] {
  return typeof v === 'number' ? [v, 0] : [v.re, v.im];
}

// A result that is not finite although its inputs were: name the error.
function checkFinite(x: number, inputs: readonly number[]): number {
  if (Number.isFinite(x)) return x;
  if (inputs.every(Number.isFinite)) {
    if (Number.isNaN(x)) throw new MathError('Domain', 'Result is undefined');
    throw new MathError('Overflow', 'Result is too large');
  }
  return x;
}

function checkComplex(re: number, im: number, inputs: readonly number[]): MathScalar {
  return complex(checkFinite(re, inputs), checkFinite(im, inputs));
}

export function add(a: MathScalar, b: MathScalar): MathScalar {
  if (typeof a === 'number' && typeof b === 'number') return checkFinite(a + b, [a, b]);
  const [ar, ai] = parts(a);
  const [br, bi] = parts(b);
  return checkComplex(ar + br, ai + bi, [ar, ai, br, bi]);
}

export function sub(a: MathScalar, b: MathScalar): MathScalar {
  if (typeof a === 'number' && typeof b === 'number') return checkFinite(a - b, [a, b]);
  const [ar, ai] = parts(a);
  const [br, bi] = parts(b);
  return checkComplex(ar - br, ai - bi, [ar, ai, br, bi]);
}

export function mul(a: MathScalar, b: MathScalar): MathScalar {
  if (typeof a === 'number' && typeof b === 'number') return checkFinite(a * b, [a, b]);
  const [ar, ai] = parts(a);
  const [br, bi] = parts(b);
  return checkComplex(ar * br - ai * bi, ar * bi + ai * br, [ar, ai, br, bi]);
}

export function div(a: MathScalar, b: MathScalar): MathScalar {
  const [br, bi] = parts(b);
  if (br === 0 && bi === 0) throw new MathError('DivideByZero', 'Cannot divide by 0');
  if (typeof a === 'number' && typeof b === 'number') return checkFinite(a / b, [a, b]);
  const [ar, ai] = parts(a);
  // Smith's method: avoids overflow in br*br + bi*bi.
  if (Math.abs(br) >= Math.abs(bi)) {
    const r = bi / br;
    const d = br + bi * r;
    return checkComplex((ar + ai * r) / d, (ai - ar * r) / d, [ar, ai, br, bi]);
  }
  const r = br / bi;
  const d = br * r + bi;
  return checkComplex((ar * r + ai) / d, (ai * r - ar) / d, [ar, ai, br, bi]);
}

export function neg(a: MathScalar): MathScalar {
  if (typeof a === 'number') return -a;
  return complex(-a.re, -a.im);
}

function complexExp(re: number, im: number): MathScalar {
  const m = Math.exp(re);
  return checkComplex(m * Math.cos(im), m * Math.sin(im), [re, im]);
}

function complexLog(re: number, im: number): [number, number] {
  return [Math.log(Math.hypot(re, im)), Math.atan2(im, re)];
}

function intPow(a: MathScalar, n: number): MathScalar {
  // Exponentiation by squaring keeps i^2 exactly -1.
  let result: MathScalar = 1;
  let base = a;
  let k = Math.abs(n);
  while (k > 0) {
    if (k & 1) result = mul(result, base);
    k >>>= 1;
    if (k > 0) base = mul(base, base);
  }
  return n < 0 ? div(1, result) : result;
}

/**
 * a ^ b. A negative base with a fractional exponent is a Domain error unless `allowComplex`
 * (complex mode), which gives the principal complex value.
 */
export function pow(a: MathScalar, b: MathScalar, allowComplex = false): MathScalar {
  if (typeof a === 'number' && typeof b === 'number') {
    if (a === 0 && b < 0) throw new MathError('DivideByZero', 'Cannot divide by 0');
    if (a < 0 && !Number.isInteger(b) && !allowComplex) {
      throw new MathError('Domain', 'A negative number to a fractional power is not real');
    }
    if (a >= 0 || Number.isInteger(b)) return checkFinite(Math.pow(a, b), [a, b]);
  }
  const [ar, ai] = parts(a);
  const [br, bi] = parts(b);
  if (bi === 0 && Number.isInteger(br) && Math.abs(br) <= 1024) return intPow(a, br);
  if (ar === 0 && ai === 0) {
    if (br > 0) return 0;
    throw new MathError('DivideByZero', 'Cannot divide by 0');
  }
  const [lr, li] = complexLog(ar, ai);
  return complexExp(br * lr - bi * li, br * li + bi * lr);
}

/** Absolute value (modulus for complex). */
export function absValue(a: MathScalar): number {
  if (typeof a === 'number') return Math.abs(a);
  return Math.hypot(a.re, a.im);
}

/** The value as a real number, or a Domain error if it has an imaginary part. */
export function toReal(v: MathValue, what = 'This function'): number {
  if (typeof v === 'number') return v;
  if (v.kind === 'complex') throw new MathError('Domain', `${what} needs a real number`);
  if (v.kind === 'expr') throw new MathError('Arguments', `${what} needs a number, not the expression ${v.text}`);
  if (v.kind === 'quantity') throw new MathError('Arguments', `${what} needs a plain number, not a value with units`);
  throw new MathError('Arguments', `${what} needs a number, not a ${v.kind}`);
}
