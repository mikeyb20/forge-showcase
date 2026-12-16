// packages/forge-sdk/src/math/integrate.ts
// Antiderivatives (M-37, F-39): a table of standard forms with a linear inner argument
// (AC-180), substitution g'(x)·f(g(x)) (AC-181), integration by parts (AC-182) and rational
// functions through partial fractions (AC-183). Every answer is differentiated again and
// compared with the input at sample points before it is returned (AC-185), so a wrong
// antiderivative is never shown. No "+ C": the answer is valid input again.

import { partialFractions } from './algebra';
import {
  add,
  diff,
  div,
  expand,
  fn,
  freeSymbols,
  fromPoly,
  int,
  isNum,
  isZero,
  key,
  MINUS_ONE,
  mul,
  neg,
  num,
  ONE,
  PI,
  pow,
  simplify,
  sqrt,
  sub,
  substitute,
  sym,
  toNumber,
  toPoly,
  type Poly,
  type Sym,
} from './cas';
import { MathError } from './errors';
import { q, qToNumber } from './rational';

const MAX_DEPTH = 6;
/** Highest polynomial degree integration by parts repeats down from. */
const PARTS_MAX_DEGREE = 12;

const has = (s: Sym, v: string) => freeSymbols(s).has(v);

/** a when u = a·v + b with a a nonzero constant, else null. */
function linearSlope(u: Sym, v: string, deg: boolean): Sym | null {
  const d = simplify(diff(u, v, deg));
  return !has(d, v) && !isZero(d) ? d : null;
}

const abs = (s: Sym) => fn('abs', [s]);
const ln = (s: Sym) => fn('ln', [s]);

/**
 * An antiderivative of s in v, or null when none of the rules find one. The answer is
 * checked: its derivative must equal s at sample points (AC-185).
 */
export function antiderivative(s: Sym, v: string, deg = false): Sym | null {
  const r = integ(simplify(s), v, deg, 0);
  if (!r) return null;
  const out = simplify(r);
  return checks(out, s, v, deg) ? out : null;
}

/** d/dv F agrees with f at sample points where both are defined. */
function checks(F: Sym, f: Sym, v: string, deg: boolean): boolean {
  let dF: Sym;
  try {
    dF = diff(F, v, deg);
  } catch (e) {
    if (e instanceof MathError && e.kind !== 'TooLong') return false;
    throw e;
  }
  const xs = [0.37, 1.21, 2.73, -0.61, -1.9, 0.083, 4.4, -3.3, 7.7, 0.55];
  let agree = 0;
  for (const x of xs) {
    const at = new Map([[v, x]]);
    let a: number;
    let b: number;
    try {
      a = toNumber(dF, deg, at);
      b = toNumber(f, deg, at);
    } catch (e) {
      if (e instanceof MathError && e.kind !== 'TooLong') continue;
      throw e;
    }
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
    if (Math.abs(a - b) > 1e-7 * Math.max(1, Math.abs(b))) return false;
    agree++;
  }
  return agree >= 4;
}

function attempt(f: () => Sym | null): Sym | null {
  try {
    return f();
  } catch (e) {
    if (e instanceof MathError && e.kind !== 'TooLong') return null;
    throw e;
  }
}

function integ(s: Sym, v: string, deg: boolean, depth: number): Sym | null {
  if (depth > MAX_DEPTH) return null;
  if (!has(s, v)) return mul(s, sym(v));
  if (s.t === 'add') {
    const parts: Sym[] = [];
    for (const t of s.terms) {
      const r = integ(t, v, deg, depth + 1);
      if (!r) return attempt(() => rational(s, v)) ?? null;
      parts.push(r);
    }
    return add(...parts);
  }
  // Constant factors out.
  if (s.t === 'mul') {
    const consts = s.fs.filter((f) => !has(f, v));
    if (consts.length > 0) {
      const rest = mul(...s.fs.filter((f) => has(f, v)));
      const r = integ(rest, v, deg, depth + 1);
      return r ? mul(...consts, r) : null;
    }
  }
  return (
    attempt(() => table(s, v, deg)) ??
    attempt(() => rational(s, v)) ??
    attempt(() => substitution(s, v, deg, depth)) ??
    attempt(() => byParts(s, v, deg, depth)) ??
    attempt(() => viaExpand(s, v, deg, depth))
  );
}

// --- AC-180: standard forms, with a linear inner argument u = a·v + b ---

function table(s: Sym, v: string, deg: boolean): Sym | null {
  // u itself: ∫u = u^2/(2a).
  {
    const a = linearSlope(s, v, deg);
    if (a) return div(pow(s, int(2)), mul(int(2), a));
  }
  const angleOut = deg ? div(int(180), PI) : ONE; // ∫sin(x°) dx = -(180/π)·cos(x°)
  if (s.t === 'pow') {
    const { b, e } = s;
    if (!has(e, v)) {
      const a = linearSlope(b, v, deg);
      if (a) {
        if (isNum(e) && e.v.n === -1n && e.v.d === 1n) return div(ln(abs(b)), a);
        return div(pow(b, add(e, ONE)), mul(add(e, ONE), a));
      }
      // 1/cos(u)^2 → tan(u)/a; 1/sin(u)^2 → -1/(a·tan(u)).
      if (b.t === 'fn' && isNum(e) && e.v.n === -2n && e.v.d === 1n) {
        const u = b.args[0]!;
        const a2 = linearSlope(u, v, deg);
        if (a2 && b.name === 'cos') return mul(fn('tan', [u], deg), angleOut, pow(a2, MINUS_ONE));
        if (a2 && b.name === 'sin') return neg(mul(angleOut, pow(mul(a2, fn('tan', [u], deg)), MINUS_ONE)));
      }
      // sin(u)^2 = (1 − cos 2u)/2, cos(u)^2 = (1 + cos 2u)/2.
      if (b.t === 'fn' && (b.name === 'sin' || b.name === 'cos') && isNum(e) && e.v.n === 2n && e.v.d === 1n) {
        const u = b.args[0]!;
        const a2 = linearSlope(u, v, deg);
        if (!a2 || deg) return null;
        const half = div(sym(v), int(2));
        const wave = div(fn('sin', [mul(int(2), u)]), mul(int(4), a2));
        return b.name === 'sin' ? sub(half, wave) : add(half, wave);
      }
      // 1/√(A v^2 + B v + C).
      if (isNum(e) && e.v.n === -1n && e.v.d === 2n) return inverseSqrtQuadratic(b, v, deg);
      return null;
    }
    if (!has(b, v)) {
      // c^u = e^(u ln c): ∫ = c^u / (a ln c).
      const a = linearSlope(e, v, deg);
      if (!a) return null;
      if (b.t === 's' && b.name === 'e') return div(s, a);
      return div(s, mul(a, ln(b)));
    }
    return null;
  }
  if (s.t === 'fn' && s.args.length === 1) {
    const u = s.args[0]!;
    const a = linearSlope(u, v, deg);
    if (!a) return null;
    const over = (x: Sym) => div(x, a);
    const trig = (x: Sym) => mul(x, angleOut, pow(a, MINUS_ONE));
    switch (s.name) {
      case 'sin':
        return trig(neg(fn('cos', [u], deg)));
      case 'cos':
        return trig(fn('sin', [u], deg));
      case 'tan':
        return trig(neg(ln(abs(fn('cos', [u], deg)))));
      case 'sinh':
        return over(fn('cosh', [u]));
      case 'cosh':
        return over(fn('sinh', [u]));
      case 'tanh':
        return over(ln(fn('cosh', [u])));
      case 'ln':
        return over(sub(mul(u, ln(u)), u));
      case 'atan':
      case 'arctan':
        // In degree mode atan answers in degrees: scale the u-terms.
        return over(sub(mul(u, fn('atan', [u], deg)), mul(angleOut, div(ln(add(pow(u, int(2)), ONE)), int(2)))));
      case 'asin':
      case 'arcsin':
        return over(add(mul(u, fn('asin', [u], deg)), mul(angleOut, sqrt(sub(ONE, pow(u, int(2)))))));
      case 'acos':
      case 'arccos':
        return over(sub(mul(u, fn('acos', [u], deg)), mul(angleOut, sqrt(sub(ONE, pow(u, int(2)))))));
    }
  }
  return null;
}

/** ∫ 1/√(A v^2 + B v + C) for a quadratic under the root. */
function inverseSqrtQuadratic(p: Sym, v: string, deg: boolean): Sym | null {
  const P = toPoly(expand(p), v);
  if (!P || P.length !== 3) return null;
  const [C, B, A] = P.map(qToNumber) as [number, number, number];
  const Aq = num(P[2]!);
  const Bq = num(P[1]!);
  const lin = add(mul(int(2), Aq, sym(v)), Bq); // 2Av + B
  if (A < 0) {
    const D = B * B - 4 * A * C;
    if (!(D > 0)) return null;
    const Dq = sub(mul(Bq, Bq), mul(int(4), Aq, num(P[0]!)));
    const angleOut = deg ? div(int(180), PI) : ONE;
    // d/dv asin(-(2Av+B)/√D) = √(-A)/√p, so ∫ = asin(…)/√(-A).
    return div(fn('asin', [div(neg(lin), sqrt(Dq))], deg), mul(angleOut, sqrt(neg(Aq))));
  }
  // A > 0: ln|2√A·√p + 2Av + B| / √A.
  return div(ln(abs(add(mul(int(2), sqrt(Aq), sqrt(p)), lin))), sqrt(Aq));
}

// --- AC-183: rational functions through partial fractions ---

function rational(s: Sym, v: string): Sym | null {
  const pf = partialFractions(s, v);
  if (!pf) return null;
  const x = sym(v);
  const terms: Sym[] = [];
  // Polynomial part: power rule.
  pf.quo.forEach((c, k) => terms.push(mul(num(c), div(pow(x, int(k + 1)), int(k + 1)))));
  for (const { numer, f, j } of pf.parts) {
    const F = fromPoly(f, v);
    if (f.length === 2) {
      // c/(a v + b)^j.
      const c = num(numer[0]!);
      const a = num(f[1]!);
      terms.push(j === 1 ? mul(c, div(ln(abs(F)), a)) : mul(c, div(pow(F, int(1 - j)), mul(int(1 - j), a))));
      continue;
    }
    if (f.length !== 3 || j !== 1) return null; // repeated quadratics: not here
    terms.push(quadraticPart(numer, f, v));
  }
  return add(...terms);
}

/** (B v + C)/(a v^2 + b v + c) with b^2 < 4ac: a ln term and an atan term. */
function quadraticPart(numer: Poly, f: Poly, v: string): Sym {
  const x = sym(v);
  const [c, b, a] = f.map((t) => num(t)) as [Sym, Sym, Sym];
  const Bn = num(numer[1] ?? q(0));
  const Cn = num(numer[0] ?? q(0));
  const F = fromPoly(f, v);
  // B v + C = (B/2a)(2a v + b) + (C - B b/(2a)).
  const k1 = div(Bn, mul(int(2), a));
  const k2 = sub(Cn, mul(k1, b));
  const w = sqrt(sub(mul(int(4), a, c), pow(b, int(2)))); // √(4ac - b^2)
  const atanTerm = mul(k2, int(2), pow(w, MINUS_ONE), fn('atan', [div(add(mul(int(2), a, x), b), w)]));
  const parts: Sym[] = [];
  if (!isZero(k1)) parts.push(mul(k1, ln(F)));
  if (!isZero(k2)) parts.push(atanTerm);
  return add(...parts);
}

// --- AC-181: substitution g'(v)·f(g(v)) ---

/** Inner expressions worth trying as u: function arguments, bases and exponents. */
function candidates(s: Sym, v: string, out: Sym[] = []): Sym[] {
  if (out.length > 24) return out;
  switch (s.t) {
    case 'fn':
      for (const a of s.args) if (has(a, v)) out.push(a);
      s.args.forEach((a) => candidates(a, v, out));
      if (has(s, v)) out.push(s);
      break;
    case 'pow':
      if (has(s.b, v)) out.push(s.b);
      if (has(s.e, v)) out.push(s.e);
      candidates(s.b, v, out);
      candidates(s.e, v, out);
      break;
    case 'add':
    case 'mul':
      for (const t of s.t === 'add' ? s.terms : s.fs) candidates(t, v, out);
      break;
  }
  return out;
}

/** s with every occurrence of the subexpression `g` replaced by `t`. */
function replace(s: Sym, g: Sym, t: Sym, deg: boolean): Sym {
  if (key(s) === key(g)) return t;
  switch (s.t) {
    case 'add':
      return add(...s.terms.map((x) => replace(x, g, t, deg)));
    case 'mul':
      return mul(...s.fs.map((x) => replace(x, g, t, deg)));
    case 'pow':
      return pow(replace(s.b, g, t, deg), replace(s.e, g, t, deg));
    case 'fn':
      return fn(s.name, s.args.map((x) => replace(x, g, t, deg)), deg);
    default:
      return s;
  }
}

function substitution(s: Sym, v: string, deg: boolean, depth: number): Sym | null {
  const t = `${v}_u`;
  const tried = new Set<string>();
  for (const g of candidates(s, v)) {
    const k = key(g);
    if (tried.has(k) || key(g) === key(sym(v)) || linearSlope(g, v, deg)) continue;
    tried.add(k);
    const dg = simplify(diff(g, v, deg));
    if (isZero(dg)) continue;
    const r = simplify(replace(simplify(div(s, dg)), g, sym(t), deg));
    if (has(r, v)) continue;
    const inner = integ(r, t, deg, depth + 1);
    if (inner) return substitute(inner, new Map([[t, g]]), deg);
  }
  return null;
}

// --- AC-182: integration by parts ---

function isPolynomialIn(s: Sym, v: string): Poly | null {
  const p = toPoly(expand(s), v);
  return p && p.length >= 2 && p.length - 1 <= PARTS_MAX_DEGREE ? p : null;
}

/** e^(a v + b)·sin or cos(c v + d): the closed form that parts goes round in a circle to. */
function expTrig(s: Sym, v: string, deg: boolean): Sym | null {
  if (deg || s.t !== 'mul' || s.fs.length !== 2) return null;
  const ex = s.fs.find((f) => f.t === 'pow' && f.b.t === 's' && f.b.name === 'e');
  const tr = s.fs.find((f) => f.t === 'fn' && (f.name === 'sin' || f.name === 'cos'));
  if (!ex || !tr || ex.t !== 'pow' || tr.t !== 'fn') return null;
  const a = linearSlope(ex.e, v, deg);
  const c = linearSlope(tr.args[0]!, v, deg);
  if (!a || !c) return null;
  const u = tr.args[0]!;
  const sn = fn('sin', [u]);
  const cs = fn('cos', [u]);
  const den = add(pow(a, int(2)), pow(c, int(2)));
  // ∫e^(av)sin(cv) = e^(av)(a sin − c cos)/(a²+c²); ∫e^(av)cos(cv) = e^(av)(a cos + c sin)/(a²+c²).
  const body = tr.name === 'sin' ? sub(mul(a, sn), mul(c, cs)) : add(mul(a, cs), mul(c, sn));
  return div(mul(ex, body), den);
}

function byParts(s: Sym, v: string, deg: boolean, depth: number): Sym | null {
  const cyclic = expTrig(s, v, deg);
  if (cyclic) return cyclic;
  // A lone ln/atan/asin/acos: u = f, dv = 1 (the table covers linear insides).
  const fs = s.t === 'mul' ? s.fs : [s];
  // P(v)·f(v): P differentiated down to 0, f integrated up (tabular).
  for (let i = 0; i < fs.length; i++) {
    const rest = mul(...fs.filter((_, j) => j !== i));
    const P = isPolynomialIn(rest, v);
    if (!P) continue;
    const f = fs[i]!;
    const kind = partsKind(f);
    if (kind === 'repeat') {
      // ∫P·f = P·F1 − P'·F2 + P''·F3 − …
      const terms: Sym[] = [];
      let p: Sym = fromPoly(P, v);
      let F: Sym | null = f;
      let sign = 1;
      for (let k = 0; k <= P.length - 1; k++) {
        F = F ? integ(F, v, deg, depth + 1) : null;
        if (!F) return null;
        terms.push(mul(int(sign), p, F));
        p = simplify(diff(p, v, deg));
        sign = -sign;
      }
      return add(...terms);
    }
    if (kind === 'log') {
      // u = f (ln, atan …), dv = P: Q·f − ∫Q·f'.
      const Q = integ(fromPoly(P, v), v, deg, depth + 1);
      if (!Q) return null;
      const rest2 = integ(simplify(mul(Q, diff(f, v, deg))), v, deg, depth + 1);
      return rest2 ? sub(mul(Q, f), rest2) : null;
    }
  }
  if (fs.length === 1 && partsKind(s) === 'log') {
    const rest2 = integ(simplify(mul(sym(v), diff(s, v, deg))), v, deg, depth + 1);
    return rest2 ? sub(mul(sym(v), s), rest2) : null;
  }
  return null;
}

/** 'repeat': e^(av+b), sin, cos, sinh, cosh of a linear argument; 'log': ln, atan, asin, acos. */
function partsKind(f: Sym): 'repeat' | 'log' | null {
  if (f.t === 'pow' && f.b.t === 's' && f.b.name === 'e') return 'repeat';
  if (f.t === 'pow' && isNum(f.b)) return 'repeat';
  if (f.t !== 'fn') return null;
  if (['sin', 'cos', 'sinh', 'cosh'].includes(f.name)) return 'repeat';
  if (['ln', 'atan', 'arctan', 'asin', 'arcsin', 'acos', 'arccos'].includes(f.name)) return 'log';
  return null;
}

function viaExpand(s: Sym, v: string, deg: boolean, depth: number): Sym | null {
  const e = expand(s);
  if (key(e) === key(s)) return null;
  return integ(simplify(e), v, deg, depth + 1);
}

