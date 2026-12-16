// packages/forge-sdk/src/math/cas.ts
// Symbolic layer (M-35, F-39): exact answers (AC-168, AC-169), expand (AC-170), simplify
// (AC-171) and diff (AC-172). Own code, no dependency (D-44). Expressions are kept in one
// canonical form as they are built: sums collect like terms, products collect powers of the
// same base, numbers stay exact rationals and roots of whole numbers are pulled apart
// (√72 = 6√2). Every printed answer is valid calculator input again (AC-173).
//
// Work is charged to the evaluator's step budget (AC-162, D-64), so a huge expand stops with
// a TooLong error instead of hanging.

import type { MathNode } from './ast';
import { MathError } from './errors';
import { callReal, hasOwn, lookupFunction } from './functions';
import {
  Q0,
  Q1,
  QM1,
  extractRoot,
  q,
  qAdd,
  qDiv,
  qEq,
  qFromNumber,
  qIsInt,
  qIsOne,
  qIsZero,
  qMul,
  qNeg,
  qPowInt,
  qSign,
  qToNumber,
  qToString,
  qSub,
  type Q,
} from './rational';

export type Sym =
  | { readonly t: 'q'; readonly v: Q }
  | { readonly t: 's'; readonly name: string }
  | { readonly t: 'add'; readonly terms: readonly Sym[] }
  | { readonly t: 'mul'; readonly fs: readonly Sym[] }
  | { readonly t: 'pow'; readonly b: Sym; readonly e: Sym }
  | { readonly t: 'fn'; readonly name: string; readonly args: readonly Sym[] };

/** Most terms one sum may hold. */
export const CAS_MAX_TERMS = 5000;

// --- budget ---

let budget: { left: number } | null = null;

/** Run `fn` charging CAS work to `b` (the evaluator's shared step budget). */
export function withCasBudget<T>(b: { left: number }, fn: () => T): T {
  const outer = budget;
  budget = b;
  try {
    return fn();
  } finally {
    budget = outer;
  }
}

function tick(n = 1): void {
  if (budget && (budget.left -= n) < 0) {
    throw new MathError('TooLong', 'Too long to work out: try a smaller expression');
  }
}

/** Thrown when an expression has no exact or symbolic form here (lists, i, floor of x…). */
export class NotSymbolic extends MathError {
  constructor(message: string) {
    super('Arguments', message);
  }
}

// --- atoms ---

export const num = (v: Q): Sym => ({ t: 'q', v });
export const int = (n: number | bigint): Sym => num(q(n));
export const sym = (name: string): Sym => ({ t: 's', name });
export const ZERO = num(Q0);
export const ONE = num(Q1);
export const MINUS_ONE = num(QM1);
export const HALF = num(q(1, 2));
export const PI = sym('pi');
export const E = sym('e');

export const isNum = (s: Sym): s is { t: 'q'; v: Q } => s.t === 'q';
export const isZero = (s: Sym) => isNum(s) && qIsZero(s.v);
const isOne = (s: Sym) => isNum(s) && qIsOne(s.v);

/** A stable text key: equal keys mean equal canonical expressions. */
export function key(s: Sym): string {
  switch (s.t) {
    case 'q':
      return qToString(s.v);
    case 's':
      return s.name;
    case 'add':
      return `+(${s.terms.map(key).join(',')})`;
    case 'mul':
      return `*(${s.fs.map(key).join(',')})`;
    case 'pow':
      return `^(${key(s.b)},${key(s.e)})`;
    case 'fn':
      return `${s.name}(${s.args.map(key).join(',')})`;
  }
}

// --- sums ---

/** term = coefficient · rest; rest is null for a plain number. */
export function splitCoef(s: Sym): { c: Q; rest: Sym | null } {
  if (isNum(s)) return { c: s.v, rest: null };
  if (s.t === 'mul' && isNum(s.fs[0]!)) {
    const fs = s.fs.slice(1);
    return { c: s.fs[0].v, rest: fs.length === 1 ? fs[0]! : { t: 'mul', fs } };
  }
  return { c: Q1, rest: s };
}

export function add(...xs: Sym[]): Sym {
  tick(xs.length);
  const flat: Sym[] = [];
  for (const x of xs) {
    if (x.t === 'add') flat.push(...x.terms);
    else flat.push(x);
  }
  let constant = Q0;
  const order: string[] = [];
  const terms = new Map<string, { c: Q; rest: Sym }>();
  for (const x of flat) {
    const { c, rest } = splitCoef(x);
    if (rest === null) {
      constant = qAdd(constant, c);
      continue;
    }
    const k = key(rest);
    const prev = terms.get(k);
    if (prev) prev.c = qAdd(prev.c, c);
    else {
      terms.set(k, { c, rest });
      order.push(k);
    }
  }
  const out: Sym[] = [];
  for (const k of order) {
    const { c, rest } = terms.get(k)!;
    if (!qIsZero(c)) out.push(mulCoef(c, rest));
  }
  if (!qIsZero(constant)) out.push(num(constant));
  if (out.length > CAS_MAX_TERMS) throw new MathError('TooLong', `More than ${CAS_MAX_TERMS} terms`);
  if (out.length === 0) return ZERO;
  if (out.length === 1) return out[0]!;
  return { t: 'add', terms: sortTerms(out) };
}

function mulCoef(c: Q, rest: Sym): Sym {
  if (qIsOne(c)) return rest;
  const fs = rest.t === 'mul' ? rest.fs : [rest];
  return { t: 'mul', fs: [num(c), ...fs] };
}

/** Polynomial degree of a term in its symbols (radicals and π count as constants). */
function degree(s: Sym): number {
  switch (s.t) {
    case 'q':
      return 0;
    case 's':
      return s.name === 'pi' || s.name === 'e' ? 0 : 1;
    case 'mul':
      return s.fs.reduce((d, f) => d + degree(f), 0);
    case 'pow':
      return isNum(s.e) && degree(s.b) > 0 ? degree(s.b) * qToNumber(s.e.v) : degree(s.b) > 0 ? 1 : 0;
    case 'fn':
      return 0.5;
    case 'add':
      return Math.max(...s.terms.map(degree));
  }
}

// Variable → exponent of a term's plain symbol factors, for x^2 + 2x·y + y^2 ordering.
function monomial(s: Sym): Map<string, number> {
  const m = new Map<string, number>();
  const fs = s.t === 'mul' ? s.fs : [s];
  for (const f of fs) {
    const { b, e } = baseExp(f);
    if (b.t === 's' && b.name !== 'pi' && b.name !== 'e' && isNum(e)) m.set(b.name, (m.get(b.name) ?? 0) + qToNumber(e.v));
  }
  return m;
}

function lexCompare(a: Sym, b: Sym): number {
  const ma = monomial(a);
  const mb = monomial(b);
  const names = [...new Set([...ma.keys(), ...mb.keys()])].sort();
  for (const n of names) {
    const d = (mb.get(n) ?? 0) - (ma.get(n) ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

function sortTerms(ts: Sym[]): Sym[] {
  return ts.sort((a, b) => {
    if (isNum(a) !== isNum(b)) return isNum(a) ? 1 : -1;
    const d = degree(b) - degree(a);
    if (d !== 0) return d;
    const l = lexCompare(a, b);
    if (l !== 0) return l;
    const ka = key(splitCoef(a).rest ?? a);
    const kb = key(splitCoef(b).rest ?? b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
}

export const neg = (s: Sym): Sym => mul(MINUS_ONE, s);
export const sub = (a: Sym, b: Sym): Sym => add(a, neg(b));

// --- products ---

function baseExp(s: Sym): { b: Sym; e: Sym } {
  return s.t === 'pow' ? { b: s.b, e: s.e } : { b: s, e: ONE };
}

export function mul(...xs: Sym[]): Sym {
  tick(xs.length);
  const flat: Sym[] = [];
  for (const x of xs) {
    if (x.t === 'mul') flat.push(...x.fs);
    else flat.push(x);
  }
  let coef = Q1;
  const order: string[] = [];
  const groups = new Map<string, { b: Sym; e: Sym[] }>();
  for (const x of flat) {
    if (isNum(x)) {
      coef = qMul(coef, x.v);
      continue;
    }
    const { b, e } = baseExp(x);
    const k = key(b);
    const g = groups.get(k);
    if (g) g.e.push(e);
    else {
      groups.set(k, { b, e: [e] });
      order.push(k);
    }
  }
  if (qIsZero(coef)) return ZERO;
  const factors: Sym[] = [];
  for (const k of order) {
    const g = groups.get(k)!;
    const p = pow(g.b, g.e.length === 1 ? g.e[0]! : add(...g.e));
    // A power of a number can come back as a number, or as number · root.
    if (isNum(p)) coef = qMul(coef, p.v);
    else if (p.t === 'mul') {
      for (const f of p.fs) {
        if (isNum(f)) coef = qMul(coef, f.v);
        else factors.push(f);
      }
    } else factors.push(p);
  }
  // Numeric radicals of the same root: √2·√3 = √6.
  const merged = mergeRadicals(factors);
  coef = qMul(coef, merged.coef);
  const out = merged.factors;
  if (out.length === 0) return num(coef);
  const sorted = out.sort(factorOrder);
  if (qIsOne(coef) && sorted.length === 1) return sorted[0]!;
  return { t: 'mul', fs: qIsOne(coef) ? sorted : [num(coef), ...sorted] };
}

function factorRank(s: Sym): number {
  if (s.t === 'pow' && isNum(s.b)) return 0; // radicals first: 2√2·π
  if (s.t === 's' && (s.name === 'pi' || s.name === 'e')) return 1;
  if (s.t === 's' || (s.t === 'pow' && s.b.t === 's')) return 2;
  if (s.t === 'fn') return 3;
  return 4;
}

function factorOrder(a: Sym, b: Sym): number {
  const r = factorRank(a) - factorRank(b);
  if (r !== 0) return r;
  const da = degree(baseExp(a).b);
  const db = degree(baseExp(b).b);
  if (da !== db) return da - db;
  const ka = key(baseExp(a).b);
  const kb = key(baseExp(b).b);
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

function mergeRadicals(fs: Sym[]): { coef: Q; factors: Sym[] } {
  const byExp = new Map<string, { e: Q; base: Q }>();
  const rest: Sym[] = [];
  for (const f of fs) {
    if (f.t === 'pow' && isNum(f.b) && isNum(f.e) && qIsInt(f.b.v) && f.b.v.n > 0n) {
      const k = qToString(f.e.v);
      const prev = byExp.get(k);
      if (prev) prev.base = qMul(prev.base, f.b.v);
      else byExp.set(k, { e: f.e.v, base: f.b.v });
    } else rest.push(f);
  }
  let coef = Q1;
  for (const { e, base } of byExp.values()) {
    const p = pow(num(base), num(e));
    if (isNum(p)) coef = qMul(coef, p.v);
    else if (p.t === 'mul') {
      for (const f of p.fs) {
        if (isNum(f)) coef = qMul(coef, f.v);
        else rest.push(f);
      }
    } else rest.push(p);
  }
  return { coef, factors: rest };
}

export const div = (a: Sym, b: Sym): Sym => mul(a, pow(b, MINUS_ONE));

// --- powers ---

const SMALL_INT_POW = 4096n;

/** (n/d)^(p/r) for whole n, d: exact rational, or rational · root of a whole number. */
function numPow(b: Q, e: Q): Sym {
  if (qIsInt(e)) {
    if (e.n > SMALL_INT_POW || e.n < -SMALL_INT_POW) return { t: 'pow', b: num(b), e: num(e) };
    try {
      return num(qPowInt(b, e.n));
    } catch (err) {
      if (err instanceof MathError && err.kind === 'Overflow') return { t: 'pow', b: num(b), e: num(e) };
      throw err;
    }
  }
  if (qIsZero(b)) {
    if (qSign(e) < 0) throw new MathError('DivideByZero', 'Cannot divide by 0');
    return ZERO;
  }
  const r = Number(e.d);
  if (r > 64) return { t: 'pow', b: num(b), e: num(e) };
  let sign: Q = Q1;
  let base = b;
  if (qSign(b) < 0) {
    if (r % 2 === 0) throw new NotSymbolic('An even root of a negative number is not real');
    if (e.n % 2n !== 0n) sign = QM1;
    base = qNeg(b);
  }
  // Write e = whole + p/r with 0 < p < r, then base^(p/r) = (n^p)^(1/r) / (d^p)^(1/r).
  const whole = floorQ(e);
  const p = e.n - whole * e.d;
  let coef = qMul(sign, qPowInt(base, whole));
  // Rationalise: (n/d)^(1/r) = (n · d^(r−1))^(1/r) / d.
  const pp = qPowInt(base, p);
  const inside0 = pp.n * pp.d ** BigInt(r - 1);
  coef = qDiv(coef, q(pp.d));
  const { outside, inside } = extractRoot(inside0, r);
  coef = qMul(coef, q(outside));
  if (inside === 1n) return num(coef);
  // Reduce the root: x^(2/4) = x^(1/2) is handled by e already reduced; here keep 1/r.
  const root: Sym = { t: 'pow', b: num(q(inside)), e: num(q(1, r)) };
  return qIsOne(coef) ? root : { t: 'mul', fs: [num(coef), root] };
}

export function pow(b: Sym, e: Sym): Sym {
  tick();
  if (isZero(e)) return ONE;
  if (isOne(e)) return b;
  if (isNum(b) && isNum(e)) return numPow(b.v, e.v);
  if (isOne(b)) return ONE;
  if (isZero(b)) {
    if (isNum(e) && qSign(e.v) > 0) return ZERO;
    return { t: 'pow', b, e };
  }
  // e^(ln u) = u is left alone (domain); (x^a)^n = x^(a·n) for a whole n.
  if (b.t === 'pow' && isNum(e) && qIsInt(e.v)) return pow(b.b, mul(b.e, e));
  if (b.t === 'mul' && isNum(e) && qIsInt(e.v)) return mul(...b.fs.map((f) => pow(f, e)));
  return { t: 'pow', b, e };
}

export const sqrt = (s: Sym): Sym => pow(s, HALF);

// --- functions with exact values ---

const TRIG = new Set(['sin', 'cos', 'tan']);

// sin of k/24 of a turn where exact: indexes 0..24 (multiples of 15°) cover 30°, 45°, 60°.
function sinTurn(t: Q): Sym | null {
  // t in [0, 1): fraction of a full turn.
  const k24 = qMul(t, q(24));
  if (!qIsInt(k24)) return null;
  const k = Number(k24.n); // 15° steps; 15° and 75° need nested roots, so they stay decimal
  const table: Record<number, Sym> = {
    0: ZERO,
    2: HALF, // 30°
    3: div(sqrt(int(2)), int(2)), // 45°
    4: div(sqrt(int(3)), int(2)), // 60°
    6: ONE, // 90°
  };
  const quarter = (j: number): Sym | null => (hasOwn(table, String(j)) ? table[j]! : null);
  if (k <= 6) return quarter(k);
  if (k <= 12) return quarter(12 - k);
  if (k <= 18) {
    const v = quarter(k - 12);
    return v ? neg(v) : null;
  }
  const v = quarter(24 - k);
  return v ? neg(v) : null;
}

export function floorQ(x: Q): bigint {
  return x.n >= 0n ? x.n / x.d : -((-x.n + x.d - 1n) / x.d);
}

function fracPart(x: Q): Q {
  return qSub(x, q(floorQ(x)));
}

/** sin/cos/tan of an exact angle: a rational multiple of π (radians) or a rational (degrees). */
function trigExact(name: string, a: Sym, deg: boolean): Sym | null {
  let turns: Q | null = null;
  if (deg && isNum(a)) turns = qDiv(a.v, q(360));
  if (!deg) {
    if (isZero(a)) turns = Q0;
    else if (a.t === 's' && a.name === 'pi') turns = q(1, 2);
    else if (a.t === 'mul' && a.fs.length === 2) {
      const [c, p] = a.fs;
      if (c && p && isNum(c) && p.t === 's' && p.name === 'pi') turns = qDiv(c.v, q(2));
    }
  }
  if (turns === null) return null;
  const t = fracPart(turns);
  const s = sinTurn(t);
  const c = sinTurn(fracPart(qAdd(t, q(1, 4))));
  if (name === 'sin') return s;
  if (name === 'cos') return c;
  if (s === null || c === null) return null;
  if (isZero(c)) throw new MathError('Domain', 'tan is undefined there');
  return div(s, c);
}

/**
 * asin/acos/atan of 0, ±1/2, ±√2/2, ±√3/2, ±1, ±√3, ±√3/3: multiples of 15° (M-37). Found by
 * matching the decimal to k·π/12, then only for an exact argument, so it cannot misfire.
 */
function inverseTrigExact(name: string, a: Sym, deg: boolean): Sym | null {
  if (!isExactConstant(a)) return null;
  const x = toNumber(a);
  const base = name.replace(/^arc/, 'a');
  const r = base === 'asin' ? Math.asin(x) : base === 'acos' ? Math.acos(x) : Math.atan(x);
  if (!Number.isFinite(r)) return null;
  const k = Math.round(r / (Math.PI / 12));
  if (Math.abs(r - (k * Math.PI) / 12) > 1e-12 || ![0, 2, 3, 4, 6, 8, 9, 10, 12].includes(Math.abs(k))) return null;
  return deg ? int(15 * k) : mul(num(q(k, 12)), PI);
}

/** A built-in applied to symbolic arguments: exact where it can be, else kept as f(…). */
export function fn(name: string, args: Sym[], deg = false): Sym {
  tick();
  const [a, b] = args;
  switch (name) {
    case 'sqrt':
      return sqrt(a!);
    case 'cbrt':
      return pow(a!, num(q(1, 3)));
    case 'root':
    case 'nthRoot':
      return pow(a!, div(ONE, b!));
    case 'exp':
      return pow(E, a!);
    case 'ln':
      if (isOne(a!)) return ZERO;
      if (a!.t === 's' && a!.name === 'e') return ONE;
      if (a!.t === 'pow' && a!.b.t === 's' && a!.b.name === 'e') return a!.e;
      break;
    case 'log':
      // log(x) is base 10; log(x, b) = ln x / ln b.
      return div(fn('ln', [a!]), fn('ln', [b ?? int(10)]));
    case 'log10':
      return div(fn('ln', [a!]), fn('ln', [int(10)]));
    case 'log2':
      return div(fn('ln', [a!]), fn('ln', [int(2)]));
    case 'abs':
      if (isNum(a!)) return num(qSign(a!.v) < 0 ? qNeg(a!.v) : a!.v);
      break;
    case 'asin':
    case 'acos':
    case 'atan':
    case 'arcsin':
    case 'arccos':
    case 'arctan': {
      const v = inverseTrigExact(name, a!, deg);
      if (v) return v;
      break;
    }
    default:
      if (TRIG.has(name)) {
        const v = trigExact(name, a!, deg);
        if (v) return v;
      }
  }
  // Names the evaluator knows but that have no symbolic form here.
  if (!lookupFunction(name)) throw new NotSymbolic(`${name} has no symbolic form`);
  return { t: 'fn', name, args };
}

// --- free symbols, substitution, numbers ---

export function freeSymbols(s: Sym, out = new Set<string>()): Set<string> {
  switch (s.t) {
    case 's':
      if (s.name !== 'pi' && s.name !== 'e') out.add(s.name);
      break;
    case 'add':
      s.terms.forEach((x) => freeSymbols(x, out));
      break;
    case 'mul':
      s.fs.forEach((x) => freeSymbols(x, out));
      break;
    case 'pow':
      freeSymbols(s.b, out);
      freeSymbols(s.e, out);
      break;
    case 'fn':
      s.args.forEach((x) => freeSymbols(x, out));
      break;
  }
  return out;
}

/** Replace symbols, rebuilding through the canonical constructors. */
export function substitute(s: Sym, values: ReadonlyMap<string, Sym>, deg = false): Sym {
  switch (s.t) {
    case 'q':
      return s;
    case 's':
      return values.get(s.name) ?? s;
    case 'add':
      return add(...s.terms.map((x) => substitute(x, values, deg)));
    case 'mul':
      return mul(...s.fs.map((x) => substitute(x, values, deg)));
    case 'pow':
      return pow(substitute(s.b, values, deg), substitute(s.e, values, deg));
    case 'fn':
      return fn(s.name, s.args.map((x) => substitute(x, values, deg)), deg);
  }
}

/** The value as a double. Symbols other than π and e must be given in `at`. */
export function toNumber(s: Sym, deg = false, at?: ReadonlyMap<string, number>): number {
  switch (s.t) {
    case 'q':
      return qToNumber(s.v);
    case 's':
      if (s.name === 'pi') return Math.PI;
      if (s.name === 'e') return Math.E;
      return at?.get(s.name) ?? NaN;
    case 'add':
      return s.terms.reduce((t, x) => t + toNumber(x, deg, at), 0);
    case 'mul':
      return s.fs.reduce((t, x) => t * toNumber(x, deg, at), 1);
    case 'pow': {
      const b = toNumber(s.b, deg, at);
      const e = toNumber(s.e, deg, at);
      // Odd roots of negatives are real: (-8)^(1/3) = -2.
      if (b < 0 && isNum(s.e) && s.e.v.d % 2n === 1n) {
        const r = Math.pow(-b, e);
        return s.e.v.n % 2n === 0n ? r : -r;
      }
      return Math.pow(b, e);
    }
    case 'fn': {
      const def = lookupFunction(s.name);
      return def ? callReal(def, s.args.map((x) => toNumber(x, deg, at)), deg) : NaN;
    }
  }
}

/** True for answers shown exactly in Exact mode: rationals, roots of rationals, π (AC-169). */
export function isExactConstant(s: Sym): boolean {
  switch (s.t) {
    case 'q':
      return true;
    case 's':
      return s.name === 'pi';
    case 'add':
    case 'mul':
      return (s.t === 'add' ? s.terms : s.fs).every(isExactConstant);
    case 'pow':
      return (isNum(s.b) && isNum(s.e)) || (s.b.t === 's' && s.b.name === 'pi' && isNum(s.e) && qIsInt(s.e.v));
    case 'fn':
      return false;
  }
}

// --- expand ---

export function expand(s: Sym): Sym {
  tick();
  switch (s.t) {
    case 'q':
    case 's':
      return s;
    case 'add':
      return add(...s.terms.map(expand));
    case 'fn':
      return fn(s.name, s.args.map(expand));
    case 'pow': {
      const b = expand(s.b);
      if (b.t === 'add' && isNum(s.e) && qIsInt(s.e.v) && s.e.v.n > 1n) {
        if (s.e.v.n > 200n) throw new MathError('TooLong', 'Power too large to expand');
        let r: Sym = ONE;
        for (let k = 0n; k < s.e.v.n; k++) r = multiplyOut(r, b);
        return r;
      }
      return pow(b, expand(s.e));
    }
    case 'mul':
      return s.fs.map(expand).reduce((acc, f) => multiplyOut(acc, f), ONE);
  }
}

function multiplyOut(a: Sym, b: Sym): Sym {
  const ta = a.t === 'add' ? a.terms : [a];
  const tb = b.t === 'add' ? b.terms : [b];
  if (ta.length * tb.length > CAS_MAX_TERMS) throw new MathError('TooLong', `More than ${CAS_MAX_TERMS} terms`);
  tick(ta.length * tb.length);
  const out: Sym[] = [];
  for (const x of ta) for (const y of tb) out.push(mul(x, y));
  return add(...out);
}

// --- polynomials in one variable (for simplify's cancelling) ---

export type Poly = Q[]; // ascending powers

export function toPoly(s: Sym, v: string): Poly | null {
  const p: Poly = [];
  const terms = s.t === 'add' ? s.terms : [s];
  for (const t of terms) {
    const { c, rest } = splitCoef(t);
    let k = 0;
    if (rest !== null) {
      if (rest.t === 's' && rest.name === v) k = 1;
      else if (rest.t === 'pow' && rest.b.t === 's' && rest.b.name === v && isNum(rest.e) && qIsInt(rest.e.v) && rest.e.v.n > 0n && rest.e.v.n < 200n) {
        k = Number(rest.e.v.n);
      } else return null;
    }
    while (p.length <= k) p.push(Q0);
    p[k] = qAdd(p[k]!, c);
  }
  return trim(p);
}

export function trim(p: Poly): Poly {
  while (p.length > 0 && qIsZero(p[p.length - 1]!)) p.pop();
  return p;
}

export function polyDivMod(a: Poly, b: Poly): { quo: Poly; rem: Poly } {
  const rem = a.slice();
  const quo: Poly = new Array<Q>(Math.max(0, a.length - b.length + 1)).fill(Q0);
  const lead = b[b.length - 1]!;
  for (let i = rem.length - b.length; i >= 0; i--) {
    tick(b.length);
    const c = qDiv(rem[i + b.length - 1]!, lead);
    quo[i] = c;
    for (let j = 0; j < b.length; j++) rem[i + j] = qSub(rem[i + j]!, qMul(c, b[j]!));
  }
  return { quo: trim(quo), rem: trim(rem.slice(0, b.length - 1)) };
}

export function polyGcd(a: Poly, b: Poly): Poly {
  let x = a;
  let y = b;
  while (y.length > 0) [x, y] = [y, polyDivMod(x, y).rem];
  const lead = x[x.length - 1]!;
  return x.map((c) => qDiv(c, lead));
}

export function fromPoly(p: Poly, v: string): Sym {
  return add(...p.map((c, k) => mul(num(c), pow(sym(v), int(k)))));
}

// Numerator and denominator over one common denominator.
export function together(s: Sym): { n: Sym; d: Sym } {
  tick();
  switch (s.t) {
    case 'add': {
      let acc = { n: ZERO as Sym, d: ONE as Sym };
      for (const t of s.terms) {
        const f = together(t);
        acc = key(acc.d) === key(f.d)
          ? { n: add(acc.n, f.n), d: acc.d }
          : { n: add(mul(acc.n, f.d), mul(f.n, acc.d)), d: mul(acc.d, f.d) };
      }
      return acc;
    }
    case 'mul': {
      const parts = s.fs.map(together);
      return { n: mul(...parts.map((p) => p.n)), d: mul(...parts.map((p) => p.d)) };
    }
    case 'pow':
      if (isNum(s.e) && qSign(s.e.v) < 0) {
        const f = together(pow(s.b, num(qNeg(s.e.v))));
        return { n: f.d, d: f.n };
      }
      return { n: s, d: ONE };
    default:
      return { n: s, d: ONE };
  }
}

/** Over one denominator with common factors cancelled; `reduced` when a factor was removed. */
function cancel(s: Sym): { s: Sym; reduced: boolean } {
  const { n, d } = together(s);
  const N = expand(n);
  const D = expand(d);
  if (isOne(D)) return { s: N, reduced: false };
  const vars = new Set([...freeSymbols(N), ...freeSymbols(D)]);
  if (vars.size === 1) {
    const v = [...vars][0]!;
    const pn = toPoly(N, v);
    const pd = toPoly(D, v);
    if (pn && pd && pd.length > 0) {
      const g = polyGcd(pn, pd);
      if (g.length > 1) {
        const qn = polyDivMod(pn, g).quo;
        const qd = polyDivMod(pd, g).quo;
        // Make the denominator monic so the sign and scale sit on top.
        const lead = qd[qd.length - 1]!;
        return { s: div(fromPoly(qn.map((c) => qDiv(c, lead)), v), fromPoly(qd.map((c) => qDiv(c, lead)), v)), reduced: true };
      }
    }
  }
  return { s: div(N, D), reduced: false };
}

/** The shortest of: as built, multiplied out, and over a common denominator with factors cancelled. */
export function simplify(s: Sym): Sym {
  const keepGoing = (e: unknown) => {
    if (!(e instanceof MathError) || e.kind === 'TooLong') throw e;
  };
  const candidates: Sym[] = [s];
  try {
    const c = cancel(s);
    // A cancelled factor always wins: (x^3 - 8)/(x^2 - 4) = (x^2 + 2x + 4)/(x + 2).
    if (c.reduced) return c.s;
    candidates.push(c.s);
  } catch (e) {
    keepGoing(e);
  }
  try {
    candidates.push(expand(s));
  } catch (e) {
    keepGoing(e);
  }
  let best = candidates[0]!;
  let bestLen = toText(best).length;
  for (const c of candidates.slice(1)) {
    const len = toText(c).length;
    if (len < bestLen) {
      best = c;
      bestLen = len;
    }
  }
  return best;
}

// --- derivative ---

export function diff(s: Sym, v: string, deg = false): Sym {
  tick();
  switch (s.t) {
    case 'q':
      return ZERO;
    case 's':
      return s.name === v ? ONE : ZERO;
    case 'add':
      return add(...s.terms.map((t) => diff(t, v, deg)));
    case 'mul': {
      const out: Sym[] = [];
      s.fs.forEach((f, i) => {
        const df = diff(f, v, deg);
        if (!isZero(df)) out.push(mul(df, ...s.fs.filter((_, j) => j !== i)));
      });
      return add(...out);
    }
    case 'pow': {
      const db = diff(s.b, v, deg);
      const de = diff(s.e, v, deg);
      if (isZero(de)) return mul(s.e, pow(s.b, sub(s.e, ONE)), db);
      // a^u: a^u · ln a · u′ (and the general u^w rule).
      return mul(s, add(mul(de, fn('ln', [s.b])), mul(s.e, db, pow(s.b, MINUS_ONE))));
    }
    case 'fn':
      return diffFn(s.name, s.args, v, deg);
  }
}

function diffFn(name: string, args: readonly Sym[], v: string, deg: boolean): Sym {
  const u = args[0]!;
  const du = diff(u, v, deg);
  if (isZero(du) && args.every((a) => isZero(diff(a, v, deg)))) return ZERO;
  // Degree mode: d/dx sin(x°) = (π/180) cos(x°).
  const angleIn = deg ? div(PI, int(180)) : ONE;
  const angleOut = deg ? div(int(180), PI) : ONE;
  const r = (outer: Sym, scale: Sym = ONE) => mul(outer, scale, du);
  switch (name) {
    case 'sin':
      return r(fn('cos', [u], deg), angleIn);
    case 'cos':
      return r(neg(fn('sin', [u], deg)), angleIn);
    case 'tan':
      return r(pow(fn('cos', [u], deg), int(-2)), angleIn);
    case 'asin':
    case 'arcsin':
      return r(pow(sub(ONE, pow(u, int(2))), num(q(-1, 2))), angleOut);
    case 'acos':
    case 'arccos':
      return r(neg(pow(sub(ONE, pow(u, int(2))), num(q(-1, 2)))), angleOut);
    case 'atan':
    case 'arctan':
      return r(pow(add(ONE, pow(u, int(2))), MINUS_ONE), angleOut);
    case 'sinh':
      return r(fn('cosh', [u]));
    case 'cosh':
      return r(fn('sinh', [u]));
    case 'tanh':
      return r(pow(fn('cosh', [u]), int(-2)));
    case 'asinh':
    case 'arsinh':
      return r(pow(add(pow(u, int(2)), ONE), num(q(-1, 2))));
    case 'acosh':
    case 'arcosh':
      return r(pow(sub(pow(u, int(2)), ONE), num(q(-1, 2))));
    case 'atanh':
    case 'artanh':
      return r(pow(sub(ONE, pow(u, int(2))), MINUS_ONE));
    case 'ln':
      return r(pow(u, MINUS_ONE));
    case 'log':
      // Only reached for an unevaluated log; fn() turns log into ln/ln.
      return r(pow(mul(u, fn('ln', [int(10)])), MINUS_ONE));
    case 'abs':
      return r(fn('sign', [u]));
    case 'erf':
      return r(mul(int(2), pow(PI, num(q(-1, 2))), pow(E, neg(pow(u, int(2))))));
  }
  throw new NotSymbolic(`diff cannot differentiate ${name}`);
}

// --- printing: valid calculator input (AC-173) ---

function isAtomText(s: Sym): boolean {
  return (isNum(s) && qIsInt(s.v) && qSign(s.v) >= 0) || s.t === 's' || s.t === 'fn';
}

function symName(name: string): string {
  return name === 'pi' ? 'π' : name;
}

function powText(b: Sym, e: Sym): string {
  if (isNum(e) && qEq(e.v, q(1, 2))) {
    return isAtomText(b) ? `√${toText(b)}` : `√(${toText(b)})`;
  }
  const bt = isAtomText(b) ? toText(b) : `(${toText(b)})`;
  const et = isNum(e) && qIsInt(e.v) && qSign(e.v) >= 0 ? toText(e) : e.t === 's' ? toText(e) : `(${toText(e)})`;
  return `${bt}^${et}`;
}

function factorText(f: Sym): string {
  if (f.t === 'pow') return powText(f.b, f.e);
  if (f.t === 'add') return `(${toText(f)})`;
  return toText(f);
}

function joinFactors(fs: Sym[]): string {
  let out = '';
  fs.forEach((f, i) => {
    const t = factorText(f);
    out += i === 0 ? t : out.endsWith(')') && t.startsWith('(') ? t : `·${t}`;
  });
  return out;
}

function mulText(coef: Q, fs: readonly Sym[]): string {
  const top: Sym[] = [];
  const bottom: Sym[] = [];
  for (const f of fs) {
    if (f.t === 'pow' && isNum(f.e) && qSign(f.e.v) < 0) bottom.push(pow(f.b, num(qNeg(f.e.v))));
    else top.push(f);
  }
  const sign = qSign(coef) < 0 ? '-' : '';
  const n = coef.n < 0n ? -coef.n : coef.n;
  let topText: string;
  if (top.length === 0) topText = n.toString();
  else {
    const body = joinFactors(top);
    if (n === 1n) topText = body;
    else topText = /^[0-9.]/.test(body) ? `${n}·${body}` : `${n}${body}`;
  }
  const bottomItems: string[] = [];
  if (coef.d !== 1n) bottomItems.push(coef.d.toString());
  const bottomBody = bottom.length > 0 ? joinFactors(bottom) : '';
  if (bottomBody) bottomItems.push(bottomBody);
  if (bottomItems.length === 0) return sign + topText;
  let den = bottomItems.length === 2 ? (/^[0-9.]/.test(bottomBody) ? `${bottomItems[0]}·${bottomBody}` : `${bottomItems[0]}${bottomBody}`) : bottomItems[0]!;
  const simpleDen = (bottom.length === 0) || (bottom.length === 1 && coef.d === 1n && (isAtomText(bottom[0]!) || bottom[0]!.t === 'add'));
  const powDen = bottom.length === 1 && coef.d === 1n && bottom[0]!.t === 'pow';
  if (!simpleDen && !powDen) den = `(${den})`;
  if (bottom.length === 1 && bottom[0]!.t === 'add' && coef.d === 1n) den = factorText(bottom[0]!);
  return `${sign}${topText}/${den}`;
}

/** An expression as calculator input: "x^3 + 3x^2 + 3x + 1", "2√2", "3π/4", "(x + 1)/(x - 1)". */
export function toText(s: Sym): string {
  switch (s.t) {
    case 'q':
      return qToString(s.v);
    case 's':
      return symName(s.name);
    case 'fn':
      return `${s.name}(${s.args.map(toText).join(', ')})`;
    case 'pow':
      if (isNum(s.e) && qSign(s.e.v) < 0) return mulText(Q1, [s]);
      return powText(s.b, s.e);
    case 'mul': {
      const c = isNum(s.fs[0]!) ? s.fs[0].v : Q1;
      return mulText(c, isNum(s.fs[0]!) ? s.fs.slice(1) : s.fs);
    }
    case 'add': {
      let out = '';
      s.terms.forEach((t, i) => {
        const tt = toText(t);
        if (i === 0) out = tt;
        else out += tt.startsWith('-') ? ` - ${tt.slice(1)}` : ` + ${tt}`;
      });
      return out;
    }
  }
}

// --- from the parser's tree ---

export interface FromNodeEnv {
  deg: boolean;
  /** A value for a name, or undefined for a free symbol. Throws NotSymbolic for lists etc. */
  lookup: (name: string) => Sym | undefined;
  /** User function f(x) = …: parameters and body. */
  userFunction: (name: string) => { params: readonly string[]; body: MathNode } | undefined;
  /** expand / simplify / diff nested inside another symbolic call. */
  special: (name: string, args: readonly MathNode[], env: FromNodeEnv) => Sym | undefined;
}

const MAX_SYM_DEPTH = 32;

export function fromNode(node: MathNode, env: FromNodeEnv, bound: ReadonlyMap<string, Sym> = new Map(), depth = 0): Sym {
  tick();
  const rec = (n: MathNode) => fromNode(n, env, bound, depth);
  switch (node.type) {
    case 'num':
      return num(qFromNumber(node.value));
    case 'name': {
      const b = bound.get(node.name);
      if (b) return b;
      if (node.name === 'pi' || node.name === 'π') return PI;
      if (node.name === 'e') return E;
      if (node.name === 'i') throw new NotSymbolic('Complex numbers have no exact form here');
      return env.lookup(node.name) ?? sym(node.name);
    }
    case 'neg':
      return neg(rec(node.arg));
    case 'binary': {
      const l = rec(node.left);
      const r = rec(node.right);
      switch (node.op) {
        case '+':
          return add(l, r);
        case '-':
          return sub(l, r);
        case '*':
          return mul(l, r);
        case '/':
          if (isZero(r)) throw new MathError('DivideByZero', 'Cannot divide by 0');
          return div(l, r);
        case '^':
          return pow(l, r);
      }
      throw new NotSymbolic(`${node.op} has no symbolic form`);
    }
    case 'postfix': {
      const a = rec(node.arg);
      if (node.op === '%') return div(a, int(100));
      if (node.op === '°') return env.deg ? a : mul(a, div(PI, int(180)));
      if (isNum(a) && qIsInt(a.v) && a.v.n >= 0n && a.v.n <= 1000n) {
        let f = 1n;
        for (let k = 2n; k <= a.v.n; k++) f *= k;
        return num(q(f));
      }
      throw new NotSymbolic('! needs a whole number here');
    }
    case 'call': {
      const special = env.special(node.name, node.args, env);
      if (special) return special;
      const user = env.userFunction(node.name);
      if (user) {
        if (depth >= MAX_SYM_DEPTH) throw new MathError('TooDeep', `${node.name} calls itself too deeply`);
        if (user.params.length !== node.args.length) {
          throw new MathError('Arguments', `${node.name} takes ${user.params.length} arguments`);
        }
        const inner = new Map<string, Sym>();
        user.params.forEach((p, k) => inner.set(p, rec(node.args[k]!)));
        return fromNode(user.body, env, inner, depth + 1);
      }
      const def = lookupFunction(node.name);
      if (!def && node.args.length === 1) {
        // "x(x - 1)" is x times (x - 1).
        return mul(rec({ type: 'name', name: node.name, pos: node.pos }), rec(node.args[0]!));
      }
      if (!def) throw new NotSymbolic(`${node.name} has no symbolic form`);
      if (node.args.length < def.min || node.args.length > def.max) {
        throw new MathError('Arguments', `${node.name} takes ${def.min}–${def.max} arguments`);
      }
      return fn(node.name, node.args.map(rec), env.deg);
    }
    case 'list':
    case 'index':
      throw new NotSymbolic('Lists and matrices have no symbolic form here');
  }
}

