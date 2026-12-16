// packages/forge-sdk/src/math/algebra.ts
// Exact algebra on top of cas.ts (M-36, F-39): factor (AC-174), exact polynomial roots for
// solve(equation, x) (AC-175), limit (AC-176), taylor (AC-177) and partfrac (AC-178).
//
// Factoring is over the rationals, for one variable: square-free parts (Yun), rational roots,
// then Kronecker's search for factors of degree 2 to 4. A polynomial it cannot split comes
// back unchanged, and every answer is multiplied out again and compared with the input
// before it is returned, so a wrong split can never be shown (D-65).

import {
  add,
  diff,
  div,
  E,
  expand,
  fn,
  fromPoly,
  freeSymbols,
  int,
  isExactConstant,
  isNum,
  isZero,
  key,
  mul,
  num,
  ONE,
  polyDivMod,
  polyGcd,
  pow,
  simplify,
  sqrt,
  sub,
  substitute,
  sym,
  toNumber,
  toPoly,
  together,
  trim,
  ZERO,
  type Poly,
  type Sym,
} from './cas';
import { MathError } from './errors';
import { Q0, Q1, bgcd, q, qAdd, qDiv, qIsZero, qMul, qSub, type Q } from './rational';

// --- polynomial helpers (ascending coefficients) ---

function evalPoly(p: Poly, x: Q): Q {
  let r = Q0;
  for (let i = p.length - 1; i >= 0; i--) r = qAdd(qMul(r, x), p[i]!);
  return r;
}

function derivPoly(p: Poly): Poly {
  return trim(p.slice(1).map((c, i) => qMul(c, q(i + 1))));
}

function polyMul(a: Poly, b: Poly): Poly {
  const out: Q[] = new Array<Q>(a.length + b.length - 1).fill(Q0);
  a.forEach((x, i) => b.forEach((y, j) => (out[i + j] = qAdd(out[i + j]!, qMul(x, y)))));
  return trim(out);
}

/** p = c · P with P whole-numbered, coprime, leading coefficient positive. */
export function primitive(p: Poly): { c: Q; P: bigint[] } {
  let l = 1n;
  for (const c of p) l = (l * c.d) / bgcd(l, c.d);
  const ints = p.map((c) => (c.n * l) / c.d);
  let g = 0n;
  for (const x of ints) g = bgcd(g, x);
  if (g === 0n) g = 1n;
  if (ints[ints.length - 1]! < 0n) g = -g;
  return { c: q(g, l), P: ints.map((x) => x / g) };
}

export const toQ = (P: readonly bigint[]): Poly => P.map((x) => q(x));

// Divisors of |n| found by trial division up to 10^6 (enough for coefficients people type).
function divisors(n: bigint): bigint[] | null {
  let m = n < 0n ? -n : n;
  if (m === 0n) return null;
  const primes: [bigint, number][] = [];
  for (let p = 2n; p * p <= m && p <= 1_000_000n; p += p === 2n ? 1n : 2n) {
    let k = 0;
    while (m % p === 0n) {
      m /= p;
      k++;
    }
    if (k > 0) primes.push([p, k]);
  }
  if (m > 1n) primes.push([m, 1]);
  let out = [1n];
  for (const [p, k] of primes) {
    const next: bigint[] = [];
    for (const d of out) {
      let pk = 1n;
      for (let i = 0; i <= k; i++) {
        next.push(d * pk);
        pk *= p;
      }
    }
    out = next;
    if (out.length > 4000) return null;
  }
  return out;
}

// Square-free factors with multiplicities (Yun's algorithm over Q).
function squareFree(p: Poly): { f: Poly; m: number }[] {
  const out: { f: Poly; m: number }[] = [];
  const minus = (a: Poly, b: Poly): Poly =>
    trim(Array.from({ length: Math.max(a.length, b.length) }, (_, i) => qSub(a[i] ?? Q0, b[i] ?? Q0)));
  const b = derivPoly(p);
  const c = polyGcd(p, b);
  let w = polyDivMod(p, c).quo;
  let y = polyDivMod(b, c).quo;
  let z = minus(y, derivPoly(w));
  for (let m = 1; w.length > 1 && m <= 200; m++) {
    const g = z.length === 0 ? w : polyGcd(w, z);
    if (g.length > 1) out.push({ f: g, m });
    w = polyDivMod(w, g).quo;
    y = z.length === 0 ? [] : polyDivMod(z, g).quo;
    z = minus(y, derivPoly(w));
  }
  return out;
}

// Lagrange interpolation through (xs[i], ys[i]) with rationals.
function interpolate(xs: readonly bigint[], ys: readonly bigint[]): Poly {
  let result: Poly = [];
  for (let i = 0; i < xs.length; i++) {
    let term: Poly = [q(ys[i]!)];
    for (let j = 0; j < xs.length; j++) {
      if (j === i) continue;
      term = polyMul(term, [q(-xs[j]!, xs[i]! - xs[j]!), q(1n, xs[i]! - xs[j]!)]);
    }
    const len = Math.max(result.length, term.length);
    result = trim(Array.from({ length: len }, (_, k) => qAdd(result[k] ?? Q0, term[k] ?? Q0)));
  }
  return result;
}

const KRONECKER_TRIES = 60_000;

/** A factor of degree d of the square-free, whole-numbered g, or null. */
function kronecker(g: bigint[], d: number, tries: { left: number }): bigint[] | null {
  const G = toQ(g);
  const xs: bigint[] = [];
  const vals: bigint[] = [];
  for (let k = 0; xs.length <= d && k < 40; k++) {
    const x = BigInt(k % 2 === 0 ? k / 2 : -(k + 1) / 2);
    const v = evalPoly(G, q(x));
    if (qIsZero(v)) continue; // a rational root: handled before
    xs.push(x);
    vals.push(v.n);
  }
  if (xs.length <= d) return null;
  const divs = vals.map((v) => divisors(v));
  if (divs.some((x) => x === null)) return null;
  const options = divs.map((ds, i) => (i === 0 ? ds! : ds!.flatMap((x) => [x, -x])));
  const pick: bigint[] = new Array<bigint>(xs.length).fill(0n);
  const search = (i: number): bigint[] | null => {
    if (tries.left <= 0) return null;
    if (i === xs.length) {
      tries.left--;
      const h = interpolate(xs, pick);
      if (h.length !== d + 1 || !h.every((c) => c.d === 1n)) return null;
      const { rem, quo } = polyDivMod(G, h);
      if (rem.length !== 0 || !quo.every((c) => c.d === 1n)) return null;
      return primitive(h).P;
    }
    for (const v of options[i]!) {
      pick[i] = v;
      const r = search(i + 1);
      if (r) return r;
    }
    return null;
  };
  return search(0);
}

/** Irreducible whole-numbered factors of a square-free whole-numbered polynomial. */
function splitSquareFree(P: bigint[], tries: { left: number }): bigint[][] {
  const out: bigint[][] = [];
  let g = P.slice();
  // x as a factor.
  while (g.length > 1 && g[0] === 0n) {
    out.push([0n, 1n]);
    g = g.slice(1);
  }
  // Rational roots p/q: p divides the constant, q the leading coefficient.
  if (g.length > 2) {
    const ps = divisors(g[0]!);
    const qs = divisors(g[g.length - 1]!);
    if (ps && qs) {
      for (const qq of qs) {
        for (const pp of ps) {
          for (const p of [pp, -pp]) {
            if (g.length <= 2) break;
            if (bgcd(p, qq) !== 1n) continue;
            if (qIsZero(evalPoly(toQ(g), q(p, qq)))) {
              out.push([-p, qq]);
              g = primitive(polyDivMod(toQ(g), [q(-p), q(qq)]).quo).P;
            }
          }
        }
      }
    }
  }
  // Higher factors by Kronecker, smallest degree first, up to degree 4 (polynomials up to 8).
  const pending = [g];
  while (pending.length > 0) {
    const h = pending.pop()!;
    const deg = h.length - 1;
    let found: bigint[] | null = null;
    if (deg >= 4 && deg <= 8) {
      for (let d = 2; d <= Math.floor(deg / 2) && !found; d++) found = kronecker(h, d, tries);
    }
    if (found) {
      pending.push(found, primitive(polyDivMod(toQ(h), toQ(found)).quo).P);
    } else if (deg >= 1) out.push(h);
  }
  return out;
}

export interface Factored {
  constant: Q;
  factors: { f: bigint[]; m: number }[];
}

/** c · Π f^m over the rationals, or null when the input is not a polynomial in v. */
export function factorPoly(p: Poly): Factored {
  if (p.length === 0) return { constant: Q0, factors: [] };
  const { c, P } = primitive(p);
  const factors: { f: bigint[]; m: number }[] = [];
  const tries = { left: KRONECKER_TRIES };
  let constant = c;
  for (const { f, m } of squareFree(toQ(P))) {
    const prim = primitive(f);
    constant = qMul(constant, polyPowConst(prim.c, m));
    for (const g of splitSquareFree(prim.P, tries)) factors.push({ f: g, m });
  }
  // Fix the constant so the product equals p exactly.
  let prod: Poly = [Q1];
  for (const { f, m } of factors) for (let k = 0; k < m; k++) prod = polyMul(prod, toQ(f));
  constant = qDiv(p[p.length - 1]!, prod[prod.length - 1]!);
  factors.sort((a, b) => a.f.length - b.f.length || cmpPoly(a.f, b.f));
  return { constant, factors };
}

function polyPowConst(c: Q, m: number): Q {
  let r = Q1;
  for (let k = 0; k < m; k++) r = qMul(r, c);
  return r;
}

function cmpPoly(a: bigint[], b: bigint[]): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! < b[i]! ? 1 : -1;
  return 0;
}

function factoredSym(F: Factored, v: string): Sym {
  return mul(num(F.constant), ...F.factors.map(({ f, m }) => pow(fromPoly(toQ(f), v), int(m))));
}

function onlyVariable(s: Sym): string | null {
  const vs = freeSymbols(s);
  return vs.size === 1 ? [...vs][0]! : null;
}

function factorPart(s: Sym, v: string): Sym {
  const e = expand(s);
  const p = toPoly(e, v);
  if (!p || p.length <= 2) return s;
  const F = factorPoly(p);
  const out = factoredSym(F, v);
  // Never show a wrong split: the factors multiplied out must give the input back.
  return key(expand(out)) === key(e) ? out : s;
}

/** factor(expr) (AC-174): a polynomial or quotient of polynomials in one variable. */
export function factor(s: Sym): Sym {
  const v = onlyVariable(s);
  if (!v) return s;
  const { n, d } = together(s);
  const N = factorPart(n, v);
  const D = factorPart(d, v);
  return key(D) === key(ONE) ? N : div(N, D);
}

// --- exact roots (AC-175) ---

export interface ExactRoots {
  /** Real roots with an exact form, in order. */
  exact: Sym[];
  /** Factors of degree 3+ without a closed form here, for numeric roots. */
  numeric: Poly[];
  /** Irreducible quadratics with no real roots (complex pairs). */
  complexQuadratics: Poly[];
}

/** Roots of the numerator of `s` = 0 in v, or null when it is not a polynomial equation. */
export function polynomialRoots(s: Sym, v: string): ExactRoots | null {
  const { n, d } = together(s);
  const p = toPoly(expand(n), v);
  if (!p || p.length < 2) return null;
  const den = toPoly(expand(d), v);
  const F = factorPoly(p);
  const exact: Sym[] = [];
  const numeric: Poly[] = [];
  const complexQuadratics: Poly[] = [];
  for (const { f } of F.factors) {
    const fq = toQ(f);
    if (f.length === 2) exact.push(num(q(-f[0]!, f[1]!)));
    else if (f.length === 3) {
      const [c, b, a] = f as [bigint, bigint, bigint];
      const D = b * b - 4n * a * c;
      if (D < 0n) complexQuadratics.push(fq);
      else {
        const r = sqrt(num(q(D)));
        const two = num(q(2n * a));
        exact.push(expand(div(sub(num(q(-b)), r), two)), expand(div(add(num(q(-b)), r), two)));
      }
    } else numeric.push(fq);
  }
  // Drop roots that make the denominator 0.
  const keep = exact.filter((r) => {
    if (!den || den.length <= 1) return true;
    return Math.abs(toNumber(substitute(fromPoly(den, v), new Map([[v, r]])))) > 1e-12;
  });
  keep.sort((a, b) => toNumber(a) - toNumber(b));
  return { exact: keep, numeric, complexQuadratics };
}

// --- limits (AC-176) ---

export interface LimitResult {
  value: Sym | number;
  approximate: boolean;
}

const TINY = 1e-12;

const fnLn = (s: Sym, deg: boolean): Sym => fn('ln', [s], deg);

function valueAt(s: Sym, v: string, a: Sym): Sym | null {
  try {
    const r = simplify(substitute(s, new Map([[v, a]])));
    return Number.isFinite(toNumber(r)) ? r : null;
  } catch (e) {
    if (e instanceof MathError && e.kind !== 'TooLong') return null;
    throw e;
  }
}

function numericAt(s: Sym, v: string, x: number): number {
  try {
    return toNumber(s, false, new Map([[v, x]]));
  } catch (e) {
    if (e instanceof MathError && e.kind !== 'TooLong') return NaN;
    throw e;
  }
}

function sideSign(s: Sym, v: string, a: number, dir: number): number {
  const h = 1e-7 * Math.max(1, Math.abs(a));
  return Math.sign(numericAt(s, v, a + dir * h));
}

/**
 * lim x→a of s. a = ±Infinity is written as x = 1/t, t → 0±. `dir` 1 from above, -1 from
 * below, 0 both sides. Exact by substitution or L'Hôpital; else a numeric estimate, flagged.
 */
export function limit(s: Sym, v: string, a: number | Sym, dir: number, deg = false): LimitResult {
  if (typeof a === 'number') {
    if (!Number.isFinite(a)) {
      const t = `${v}_t`;
      const inv = substitute(s, new Map([[v, pow(sym(t), int(-1))]]), deg);
      return limit(inv, t, ZERO, a > 0 ? 1 : -1, deg);
    }
    throw new MathError('Arguments', 'The limit point must be exact or infinite');
  }
  const an = toNumber(a);
  const direct = valueAt(s, v, a);
  if (direct) return { value: direct, approximate: false };
  const exact = exactLimit(s, v, a, an, dir, deg);
  if (exact !== null) return { value: exact, approximate: false };
  return { value: numericLimit(s, v, an, dir), approximate: true };
}

/** An exact limit by L'Hôpital, a rewritten 0·∞ product or f^g = e^(g·ln f); else null. */
function exactLimit(s: Sym, v: string, a: Sym, an: number, dir: number, deg: boolean, depth = 0): Sym | number | null {
  if (depth > 2) return null;
  const tries: { n: Sym; d: Sym }[] = [together(s)];
  if (s.t === 'mul') {
    // 0·∞: move a factor that blows up at a into the denominator as 1/g.
    // 0·∞: move a factor into the denominator as 1/g, the one going to 0 or the one blowing up.
    s.fs.forEach((g, k) => {
      const at = valueAt(g, v, a);
      if (!at || Math.abs(toNumber(at)) < TINY) tries.push({ n: mul(...s.fs.filter((_, j) => j !== k)), d: pow(g, int(-1)) });
    });
  }
  for (const t of tries) {
    const guessed = { used: false };
    let r: Sym | number | null;
    try {
      r = lhopital(t.n, t.d, s, v, a, an, dir, deg, guessed);
    } catch (e) {
      // No derivative (sign, floor …) or a two-sided mismatch: try the next form.
      if (!(e instanceof MathError) || e.kind === 'TooLong') throw e;
      if (e.kind === 'Domain') throw e;
      r = null;
    }
    if (r !== null && (!guessed.used || agreesNumerically(r, s, v, an, dir))) return r;
  }
  if (s.t === 'pow' && freeSymbols(s.e).has(v)) {
    const inner = exactLimit(mul(s.e, fnLn(s.b, deg)), v, a, an, dir, deg, depth + 1) ?? directOrNull(mul(s.e, fnLn(s.b, deg)), v, a);
    if (inner === null) return null;
    if (typeof inner === 'number') return inner > 0 ? Infinity : 0;
    return simplify(pow(E, inner));
  }
  return null;
}

/** |f| grows without bound as x → a (from the side asked, or both). */
function blowsUp(f: Sym, v: string, a: number, dir: number): boolean {
  const sides = dir === 0 ? [-1, 1] : [dir];
  const scale = Math.max(1, Math.abs(a));
  return sides.every((sg) => {
    const near = Math.abs(numericAt(f, v, a + sg * 1e-9 * scale));
    const far = Math.abs(numericAt(f, v, a + sg * 1e-3 * scale));
    return Number.isFinite(far) && (!Number.isFinite(near) || (near > 10 && near > 1.5 * far));
  });
}

function agreesNumerically(r: Sym | number, s: Sym, v: string, a: number, dir: number): boolean {
  const exact = typeof r === 'number' ? r : toNumber(r);
  let est: number;
  try {
    est = numericLimit(s, v, a, dir);
  } catch (e) {
    if (e instanceof MathError && e.kind !== 'TooLong') return false;
    throw e;
  }
  if (!Number.isFinite(exact)) return !Number.isFinite(est) && Math.sign(est) === Math.sign(exact);
  return Math.abs(est - exact) <= 1e-3 * Math.max(1, Math.abs(exact));
}

function directOrNull(s: Sym, v: string, a: Sym): Sym | null {
  return valueAt(s, v, a);
}

function lhopital(n0: Sym, d0: Sym, s: Sym, v: string, a: Sym, an: number, dir: number, deg: boolean, guessed: { used: boolean }): Sym | number | null {
  let n = n0;
  let d = d0;
  for (let k = 0; k < 8; k++) {
    const nv = valueAt(n, v, a);
    const dv = valueAt(d, v, a);
    if (!nv || !dv) {
      // ∞/∞ cannot be substituted: check both grow near a, differentiate, and have the
      // answer checked against a numeric estimate below.
      if (!blowsUp(n, v, an, dir) || !blowsUp(d, v, an, dir)) return null;
      guessed.used = true;
      ({ n, d } = together(simplify(div(diff(n, v, deg), diff(d, v, deg)))));
      continue;
    }
    const nz = Math.abs(toNumber(nv)) < TINY;
    const dz = Math.abs(toNumber(dv)) < TINY;
    if (!dz) {
      const r = simplify(div(nv, dv));
      return isExactConstant(r) || isNum(r) ? r : toNumber(r);
    }
    if (!nz) {
      // c/0: infinite. The sign from each side.
      const left = sideSign(s, v, an, -1);
      const right = sideSign(s, v, an, 1);
      if (dir === 0 && left !== right) throw new MathError('Domain', 'The limit does not exist: the two sides differ');
      return (dir < 0 ? left : right) * Infinity;
    }
    guessed.used = true;
    ({ n, d } = together(simplify(div(diff(n, v, deg), diff(d, v, deg)))));
  }
  return null;
}

function numericLimit(s: Sym, v: string, a: number, dir: number): number {
  const side = (sgn: number): number => {
    // Richardson on h = 1e-2 … 1e-6.
    const hs = [1e-2, 1e-3, 1e-4, 1e-5, 1e-6].map((h) => h * Math.max(1, Math.abs(a)));
    const ys = hs.map((h) => numericAt(s, v, a + sgn * h));
    const last = ys[ys.length - 1]!;
    const prev = ys[ys.length - 2]!;
    if (!Number.isFinite(last)) return last;
    // The error shrinks about 10× per step (O(h)): remove it once, then keep only the
    // digits the last two steps agree on.
    const gap = Math.abs(last - prev);
    if (!(gap < 1e-3 * Math.max(1, Math.abs(last)))) return NaN;
    const est = last + (last - prev) / 9;
    if (gap === 0) return est;
    const unit = 10 ** Math.floor(Math.log10(gap));
    return Math.round(est / unit) * unit;
  };
  if (dir !== 0) {
    const r = side(dir);
    if (Number.isNaN(r)) throw new MathError('Domain', 'The limit does not settle');
    return r;
  }
  const l = side(-1);
  const r = side(1);
  if (Number.isNaN(l) || Number.isNaN(r) || Math.abs(l - r) > 1e-4 * Math.max(1, Math.abs(r))) {
    throw new MathError('Domain', 'The limit does not exist or does not settle');
  }
  return (l + r) / 2;
}

// --- Taylor polynomials (AC-177) ---

export const TAYLOR_MAX_ORDER = 20;

export function taylor(s: Sym, v: string, a: Sym, n: number, deg = false): Sym {
  if (!Number.isInteger(n) || n < 0 || n > TAYLOR_MAX_ORDER) {
    throw new MathError('Arguments', `The order is a whole number from 0 to ${TAYLOR_MAX_ORDER}`);
  }
  const terms: Sym[] = [];
  let dk = s;
  let fact = 1n;
  const shift = sub(sym(v), a);
  for (let k = 0; k <= n; k++) {
    if (k > 0) {
      dk = simplify(diff(dk, v, deg));
      fact *= BigInt(k);
    }
    const c = valueAt(dk, v, a);
    if (!c) throw new MathError('Domain', `The ${k}${k === 1 ? 'st' : k === 2 ? 'nd' : 'th'} derivative is undefined at that point`);
    terms.push(mul(c, num(q(1n, fact)), pow(shift, int(k))));
  }
  return add(...terms);
}

// --- partial fractions (AC-178) ---

function solveRational(A: Q[][], b: Q[]): Q[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let col = 0, row = 0; col < n; col++, row++) {
    const piv = M.findIndex((r, i) => i >= row && !qIsZero(r[col]!));
    if (piv < 0) throw new MathError('Domain', 'Could not split into partial fractions');
    [M[row], M[piv]] = [M[piv]!, M[row]!];
    const p = M[row]![col]!;
    M[row] = M[row]!.map((x) => qDiv(x, p));
    for (let i = 0; i < n; i++) {
      if (i === row || qIsZero(M[i]![col]!)) continue;
      const f = M[i]![col]!;
      M[i] = M[i]!.map((x, j) => qSub(x, qMul(f, M[row]![j]!)));
    }
  }
  return M.map((r) => r[n]!);
}

export interface PartialFractions {
  /** The polynomial part. */
  quo: Poly;
  /** numer / f^j, with numer of lower degree than f; f irreducible with whole coefficients. */
  parts: { numer: Poly; f: Poly; j: number }[];
}

/** N/D split into partial fractions over the fractions (AC-178), or null when not N/D. */
export function partialFractions(s: Sym, v: string): PartialFractions | null {
  const { n, d } = together(s);
  const N = toPoly(expand(n), v);
  const D = toPoly(expand(d), v);
  if (!N || !D || D.length < 1) return null;
  const { quo, rem } = polyDivMod(N, D);
  if (D.length < 2) return { quo, parts: [] };
  const F = factorPoly(D);
  // Unknowns: for each factor f^m and j = 1..m, a numerator of degree < deg f.
  const pieces: { f: Poly; j: number; deg: number; base: Poly }[] = [];
  for (const { f, m } of F.factors) {
    const fq = toQ(f);
    for (let j = 1; j <= m; j++) {
      let fj: Poly = [Q1];
      for (let k = 0; k < j; k++) fj = polyMul(fj, fq);
      pieces.push({ f: fq, j, deg: f.length - 1, base: polyDivMod(D, fj).quo });
    }
  }
  const size = D.length - 1;
  const A: Q[][] = Array.from({ length: size }, () => new Array<Q>(size).fill(Q0));
  let col = 0;
  for (const p of pieces) {
    for (let t = 0; t < p.deg; t++, col++) {
      // x^t · base contributes to the coefficients of R.
      p.base.forEach((c, i) => {
        if (i + t < size) A[i + t]![col] = qAdd(A[i + t]![col]!, c);
      });
    }
  }
  const b = Array.from({ length: size }, (_, i) => rem[i] ?? Q0);
  const x = solveRational(A, b);
  const parts: PartialFractions['parts'] = [];
  col = 0;
  for (const p of pieces) {
    const numer = trim(x.slice(col, col + p.deg));
    col += p.deg;
    if (numer.length > 0) parts.push({ numer, f: p.f, j: p.j });
  }
  return { quo, parts };
}

export function partfrac(s: Sym, v: string): Sym {
  const pf = partialFractions(s, v);
  if (!pf || pf.parts.length === 0 && pf.quo.length === 0 && !isZero(s)) {
    throw new MathError('Arguments', 'partfrac needs a quotient of polynomials in that variable');
  }
  if (pf.parts.length <= 1 && pf.quo.length === 0) return simplify(s);
  const terms: Sym[] = [fromPoly(pf.quo, v)];
  for (const p of pf.parts) {
    const { c, P } = primitive(p.numer);
    terms.push(mul(num(c), div(fromPoly(toQ(P), v), pow(fromPoly(p.f, v), int(p.j)))));
  }
  return add(...terms);
}

