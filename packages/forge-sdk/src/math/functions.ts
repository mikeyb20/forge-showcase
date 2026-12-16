// packages/forge-sdk/src/math/functions.ts
// Built-in functions and constants: graphing-calculator checklist rows 1 to 3 (AC-87).
// Each function has ONE real implementation shared by the evaluator (evaluate.ts, which turns
// NaN / Infinity into named errors) and the plot compiler (compile.ts, which keeps NaN as a
// gap in the curve). Implementations return NaN outside their domain and never throw.
// One- and two-argument functions use `impl` so the hot path never allocates an array;
// the few with more (or no) arguments use `implN`. Complex versions live in complex.ts.

import { gcd, lcm, mod, nCr, nPr, randInt } from './numtools';
import { binomcdf, binompdf, erf, invnorm, normcdf, normpdf, poissoncdf, poissonpdf } from './prob';
import { chi2cdf, chi2pdf, expcdf, exppdf, fcdf, fpdf, geomcdf, geompdf, invchi2, invf, invt, tcdf, tpdf, unifcdf, unifpdf } from './stats2';
import type { MathValue } from './values';

export type AngleMode = 'rad' | 'deg';

export interface MathFunctionDef {
  /** Fewest and most arguments accepted. */
  min: number;
  max: number;
  /** Value of the second argument when only one is given (log base, round digits). */
  defaultB?: number;
  /** True when the first argument is an angle (sin, cos, tan) or the result is one (asin…). */
  angle?: boolean;
  /** One- and two-argument functions: the fast path, no array per call. */
  impl?: (a: number, b: number, deg: boolean) => number;
  /** Functions taking more arguments (or none): normcdf(x, μ, σ), rand(). */
  implN?: (args: number[], deg: boolean) => number;
  /** A new value on every call (rand): never folded into a constant. */
  volatile?: boolean;
  /** The evaluator always uses the complex version (polar(r, θ) builds a complex number). */
  complexResult?: boolean;
}

/** Call a built-in on real arguments. Returns NaN outside its domain; never throws. */
export function callReal(def: MathFunctionDef, args: number[], deg: boolean): number {
  if (def.implN) return def.implN(args, deg);
  const a = args.length > 0 ? args[0]! : NaN;
  const b = args.length > 1 ? args[1]! : (def.defaultB ?? NaN);
  return def.impl!(a, b, deg);
}

const DEG = Math.PI / 180;

// --- trigonometry in degrees, exact at multiples of 90° (sin 180° = 0, tan 90° undefined) ---

function quarterTurns(x: number): number | null {
  const k = (x % 360) / 90;
  return Number.isInteger(k) ? ((k % 4) + 4) % 4 : null;
}

const SIN_Q = [0, 1, 0, -1] as const;
const COS_Q = [1, 0, -1, 0] as const;

function sinA(x: number, deg: boolean): number {
  if (!deg) return Math.sin(x);
  const q = quarterTurns(x);
  return q === null ? Math.sin((x % 360) * DEG) : SIN_Q[q]!;
}

function cosA(x: number, deg: boolean): number {
  if (!deg) return Math.cos(x);
  const q = quarterTurns(x);
  return q === null ? Math.cos((x % 360) * DEG) : COS_Q[q]!;
}

function tanA(x: number, deg: boolean): number {
  if (!deg) return Math.tan(x);
  const q = quarterTurns(x);
  if (q === null) return Math.tan((x % 360) * DEG);
  return q % 2 === 0 ? 0 : NaN;
}

const outAngle = (r: number, deg: boolean): number => (deg ? r / DEG : r);

// --- factorial and gamma ---

const FACTORIALS: number[] = [1];
for (let n = 1; n <= 170; n++) FACTORIALS.push(FACTORIALS[n - 1]! * n);

const LANCZOS_G = 7;
const LANCZOS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
  -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
  1.5056327351493116e-7,
] as const;
const SQRT_2PI = Math.sqrt(2 * Math.PI);

/** Gamma function: exact factorials at integers, Lanczos (g = 7) elsewhere. */
export function gamma(x: number): number {
  if (Number.isNaN(x)) return NaN;
  if (Number.isInteger(x)) {
    if (x <= 0) return NaN;
    return x <= 171 ? FACTORIALS[x - 1]! : Infinity;
  }
  if (x < 0.5) return Math.PI / (Math.sin(Math.PI * x) * gamma(1 - x)); // reflection
  if (x > 171.7) return Infinity;
  const z = x - 1;
  let a = LANCZOS[0];
  for (let i = 1; i < LANCZOS.length; i++) a += LANCZOS[i]! / (z + i);
  const t = z + LANCZOS_G + 0.5;
  const half = Math.pow(t, (z + 0.5) / 2); // split the power so it does not overflow early
  return SQRT_2PI * half * (half * Math.exp(-t)) * a;
}

/** n! for whole n >= 0; gamma(n + 1) for other real n; NaN for negative whole n. */
export function factorial(n: number): number {
  if (Number.isInteger(n)) {
    if (n < 0) return NaN;
    return n <= 170 ? FACTORIALS[n]! : Infinity;
  }
  return gamma(n + 1);
}

// --- rounding and roots ---

// Round half away from zero to `digits` decimals, shifting the decimal point in the
// string form so 1.005 rounds to 1.01 (as typed), not 1.00 (as stored).
function roundTo(x: number, digits: number): number {
  if (!Number.isInteger(digits) || digits < 0 || digits > 15) return NaN;
  if (!Number.isFinite(x)) return x;
  const shift = (v: number, d: number): number => {
    const [m, e] = v.toExponential().split('e');
    return Number(`${m}e${Number(e) + d}`);
  };
  const r = Math.round(shift(Math.abs(x), digits));
  return Math.sign(x) * (digits === 0 ? r : shift(r, -digits));
}

/** Real n-th root: odd roots of negatives are negative; even roots of negatives are NaN. */
export function nthRoot(x: number, n: number): number {
  if (n === 0 || Number.isNaN(x) || Number.isNaN(n)) return NaN;
  if (x < 0) {
    if (!Number.isInteger(n) || n % 2 === 0) return NaN;
    return -nthRoot(-x, n);
  }
  let r = Math.pow(x, 1 / n);
  if (Number.isInteger(n) && Math.abs(n) <= 64 && r > 0 && Number.isFinite(r)) {
    r -= (Math.pow(r, n) - x) / (n * Math.pow(r, n - 1)); // one Newton step: 27 -> 3 exactly
  }
  return r;
}

function logBase(x: number, b: number): number {
  if (x <= 0 || b <= 0 || b === 1) return NaN;
  if (b === 10) return Math.log10(x);
  if (b === 2) return Math.log2(x);
  return Math.log(x) / Math.log(b);
}

const one = (impl: (a: number, deg: boolean) => number, angle?: boolean): MathFunctionDef =>
  angle === undefined
    ? { min: 1, max: 1, impl: (a, _b, deg) => impl(a, deg) }
    : { min: 1, max: 1, angle, impl: (a, _b, deg) => impl(a, deg) };

const sinh = one((a) => Math.sinh(a));
const cosh = one((a) => Math.cosh(a));
const tanh = one((a) => Math.tanh(a));
const asinh = one((a) => Math.asinh(a));
const acosh = one((a) => (a < 1 ? NaN : Math.acosh(a)));
const atanh = one((a) => (a <= -1 || a >= 1 ? NaN : Math.atanh(a)));
const asin = one((a, deg) => outAngle(Math.asin(a), deg), true);
const acos = one((a, deg) => outAngle(Math.acos(a), deg), true);
const atan = one((a, deg) => outAngle(Math.atan(a), deg), true);
const root: MathFunctionDef = { min: 2, max: 2, impl: (a, b) => nthRoot(a, b) };
const two = (impl: (a: number, b: number) => number): MathFunctionDef => ({ min: 2, max: 2, impl });
/** Optional trailing arguments get defaults: normcdf(x) = normcdf(x, 0, 1). */
const withDefaults = (min: number, defaults: number[], f: (...a: number[]) => number): MathFunctionDef => ({
  min,
  max: defaults.length,
  implN: (args) => f(...defaults.map((d, k) => (k < args.length ? args[k]! : d))),
});
const realOnly = (f: (a: number) => number): MathFunctionDef => one(f);

export const MATH_FUNCTIONS: Readonly<Record<string, MathFunctionDef>> = {
  // Row 1: arithmetic
  sqrt: one((a) => (a < 0 ? NaN : Math.sqrt(a))),
  cbrt: one((a) => Math.cbrt(a)),
  root,
  nthRoot: root,
  abs: one((a) => Math.abs(a)),
  sign: one((a) => (a === 0 ? 0 : Math.sign(a))),
  floor: one((a) => Math.floor(a)),
  ceil: one((a) => Math.ceil(a)),
  trunc: one((a) => Math.trunc(a)),
  round: { min: 1, max: 2, defaultB: 0, impl: (a, b) => roundTo(a, b) },
  factorial: one((a) => factorial(a)),
  gamma: one((a) => gamma(a)),
  // Row 2: exponentials and logs. log(x) is base 10 as on a calculator; ln is natural.
  exp: one((a) => Math.exp(a)),
  ln: one((a) => (a <= 0 ? NaN : Math.log(a))),
  log: { min: 1, max: 2, defaultB: 10, impl: (a, b) => logBase(a, b) },
  log10: one((a) => (a <= 0 ? NaN : Math.log10(a))),
  log2: one((a) => (a <= 0 ? NaN : Math.log2(a))),
  // Row 3: trigonometry (angle mode applies to sin/cos/tan in and inverses out)
  sin: one(sinA, true),
  cos: one(cosA, true),
  tan: one(tanA, true),
  asin,
  acos,
  atan,
  arcsin: asin,
  arccos: acos,
  arctan: atan,
  atan2: { min: 2, max: 2, angle: true, impl: (y, x, deg) => outAngle(Math.atan2(y, x), deg) },
  sinh,
  cosh,
  tanh,
  asinh,
  acosh,
  atanh,
  arsinh: asinh,
  arcosh: acosh,
  artanh: atanh,
  // Complex parts (AC-105); on a real number: re(x) = x, im(x) = 0, arg = 0 or π, conj(x) = x.
  re: realOnly((a) => a),
  im: realOnly(() => 0),
  conj: realOnly((a) => a),
  arg: one((a, deg) => outAngle(a < 0 ? Math.PI : 0, deg), true),
  polar: { min: 2, max: 2, angle: true, complexResult: true, impl: (r, t, deg) => (Math.abs(sinA(t, deg)) < 1e-300 ? r * cosA(t, deg) : NaN) },
  // Number tools (AC-106)
  gcd: two(gcd),
  lcm: two(lcm),
  mod: two(mod),
  nCr: two(nCr),
  nPr: two(nPr),
  rand: { min: 0, max: 0, volatile: true, implN: () => Math.random() },
  randInt: { min: 2, max: 2, volatile: true, impl: (a, b) => randInt(a, b) },
  // Probability (AC-107)
  normpdf: withDefaults(1, [NaN, 0, 1], normpdf),
  normcdf: withDefaults(1, [NaN, 0, 1], normcdf),
  invnorm: withDefaults(1, [NaN, 0, 1], invnorm),
  binompdf: withDefaults(3, [NaN, NaN, NaN], binompdf),
  binomcdf: withDefaults(3, [NaN, NaN, NaN], binomcdf),
  poissonpdf: two(poissonpdf),
  poissoncdf: two(poissoncdf),
  erf: one((a) => erf(a)),
  // More distributions (M-39, AC-192). cdf(x, …) = P(X ≤ x); inv… is its inverse.
  tpdf: two(tpdf),
  tcdf: two(tcdf),
  invt: two(invt),
  chi2pdf: two(chi2pdf),
  chi2cdf: two(chi2cdf),
  invchi2: two(invchi2),
  fpdf: withDefaults(3, [NaN, NaN, NaN], fpdf),
  fcdf: withDefaults(3, [NaN, NaN, NaN], fcdf),
  invf: withDefaults(3, [NaN, NaN, NaN], invf),
  exppdf: withDefaults(1, [NaN, 1], exppdf),
  expcdf: withDefaults(1, [NaN, 1], expcdf),
  unifpdf: withDefaults(1, [NaN, 0, 1], unifpdf),
  unifcdf: withDefaults(1, [NaN, 0, 1], unifcdf),
  geompdf: two(geompdf),
  geomcdf: two(geomcdf),
  // Logic (M-33, AC-161): 1 is true, 0 is false, any other non-zero number is true.
  // The evaluator runs only the chosen branch of if(); a graph works out both and picks one.
  if: { min: 3, max: 3, implN: ([c, a, b]) => (Number.isNaN(c!) ? NaN : c !== 0 ? a! : b!) },
  and: two((a, b) => (Number.isNaN(a) || Number.isNaN(b) ? NaN : a !== 0 && b !== 0 ? 1 : 0)),
  or: two((a, b) => (Number.isNaN(a) || Number.isNaN(b) ? NaN : a !== 0 || b !== 0 ? 1 : 0)),
  not: one((a) => (Number.isNaN(a) ? NaN : a === 0 ? 1 : 0)),
};

/** Row 4 constants. `ans` and user variables live in the session, not here. */
export const MATH_CONSTANTS: Readonly<Record<string, MathValue>> = {
  pi: Math.PI,
  π: Math.PI,
  e: Math.E,
  i: { kind: 'complex', re: 0, im: 1 },
  /** For limit(…, x, inf) (M-36). */
  inf: Infinity,
  '∞': Infinity,
};

/** Own-key check that works on every JS engine we ship to (Hermes included). */
export function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/** Names a user cannot assign or define: constants, built-in functions and `ans`. */
export function isReservedName(name: string): boolean {
  return name === 'ans' || hasOwn(MATH_CONSTANTS, name) || hasOwn(MATH_FUNCTIONS, name);
}

/** Built-in function by name (own keys only, so "toString" is not a function). */
export function lookupFunction(name: string): MathFunctionDef | undefined {
  return hasOwn(MATH_FUNCTIONS, name) ? MATH_FUNCTIONS[name] : undefined;
}

/** Built-in constant by name. */
export function lookupConstant(name: string): MathValue | undefined {
  return hasOwn(MATH_CONSTANTS, name) ? MATH_CONSTANTS[name] : undefined;
}
