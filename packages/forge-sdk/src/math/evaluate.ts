// packages/forge-sdk/src/math/evaluate.ts
// Evaluates parsed lines against a session: angle mode, user variables and functions, `ans`
// (AC-88). Errors come back as named results (AC-89); nothing here throws to the caller.
// A session is an immutable plain object: evaluateLine returns a new one, so React state and
// storage can hold it directly.

import type { MathNode } from './ast';
import { MathError, toErrorInfo, type MathErrorInfo } from './errors';
import { formatValue } from './format';
import {
  callReal,
  hasOwn,
  isReservedName,
  lookupConstant,
  lookupFunction,
  type AngleMode,
  type MathFunctionDef,
} from './functions';
import { parseExpression, parseStatement, type MathParseOptions } from './parser';
import {
  diff as casDiff,
  expand as casExpand,
  freeSymbols,
  fromNode,
  isExactConstant,
  NotSymbolic,
  num as casNum,
  simplify as casSimplify,
  sub as casSub,
  substitute,
  toNumber as casToNumber,
  toText as casToText,
  withCasBudget,
  type FromNodeEnv,
  type Sym,
} from './cas';
import { qFromStored } from './rational';
import { antiderivative } from './integrate';
import { factor as casFactor, limit as casLimit, partfrac as casPartfrac, polynomialRoots, taylor as casTaylor } from './algebra';
import { angleOrNull, convert as convertQuantity, unitQuantity, type MathQuantity } from './units';
import { isComplex, isExpr, isQuantityValue, isList, isMatrix, isScalar, toReal, type MathMatrix, type MathScalar, type MathValue } from './values';
import { COMPLEX_FUNCTIONS, fromPolar, parts as complexParts } from './complex';
import { derivativeAt, integrate, productRange, sumRange } from './calculus';
import { checkMatrix } from './matrix';
import { odeAt, type OdeRhs } from './ode';
import { polyRoots, POLY_MAX_DEGREE, solveFromGuess, solveInRange } from './solve';
import type { CompiledFn } from './compile';
import {
  COLLECTION_FUNCTIONS,
  kindName,
  makeList,
  makeMatrix,
  prodList,
  sumList,
  vAdd,
  vCompare,
  vDiv,
  vMul,
  vNeg,
  vPow,
  vSub,
} from './collections';

export interface MathUserFunction {
  params: string[];
  body: MathNode;
  /** The line that defined it, e.g. "f(x) = x^2 + 1". */
  text: string;
}

export type ComplexForm = 'rect' | 'polar';

export interface MathSession {
  angle: AngleMode;
  /** Complex mode (AC-105): sqrt(-1) = i, ln(-1) = πi, instead of a Domain error. */
  complex?: boolean;
  /** How complex results are shown: 3 + 4i, or 5∠53.13° (polar). */
  complexForm?: ComplexForm;
  /** Exact answers where possible: 1/3, 2√2, 3π/4 (M-35, AC-168). */
  exact?: boolean;
  vars: Readonly<Record<string, MathValue>>;
  fns: Readonly<Record<string, MathUserFunction>>;
  ans?: MathValue;
}

export type MathResult<T> = { ok: true; value: T } | { ok: false; error: MathErrorInfo };

export type MathLineOutcome =
  /** approximate: a limit was estimated numerically (shown with "≈"). */
  | { kind: 'value'; value: MathValue; text: string; approximate?: true }
  | { kind: 'assign'; name: string; value: MathValue; text: string; approximate?: true }
  | { kind: 'define'; name: string; params: string[]; text: string };

export interface MathLineResult {
  result: MathResult<MathLineOutcome>;
  /** The session after the line; the same object when the line failed. */
  session: MathSession;
}

export interface MathEvalOptions extends MathParseOptions {
  /** Variables, functions and ans to read (never changed). */
  session?: MathSession;
  /** Overrides the session's angle mode. Default 'rad'. */
  angle?: AngleMode;
  /** Work budget (evaluation steps) before a TooLong error. Default MAX_STEPS. */
  maxSteps?: number;
}

/** Calls into user functions deeper than this stop with a TooDeep error. */
export const MAX_CALL_DEPTH = 32;

/**
 * Evaluation steps one line may take before it stops with a TooLong error (AC-162), so a
 * line such as sum(sum(k, k, 1, 10^6), j, 1, 10^6) cannot hang the page or the Assistant.
 * One step is one node of the expression worked out once; a 10^6-term sum of k^2 is about 3.
 */
export const MAX_STEPS = 20_000_000;

/**
 * Names the evaluator handles itself because an argument is an expression in a variable,
 * not a value: sum(k^2, k, 1, 10), deriv(x^3, x, 2), solve(x^2 == 2, x, 1). `if` is here so
 * only the chosen branch runs. sum and prod with one argument add up a list instead.
 */
export const SPECIAL_FORMS: Readonly<Record<string, string>> = {
  if: 'if(condition, then, else) only works out the chosen branch',
  sum: 'sum(list) or sum(expression, k, from, to)',
  prod: 'prod(list) or prod(expression, k, from, to)',
  deriv: 'deriv(expression, x, at) slope at a point',
  integral: 'integral(expression, x, from, to) definite integral (exact in Exact mode when it can be), or integral(expression, x) = integrate',
  solve: 'solve(equation, x) exact roots of a polynomial (other equations: roots from -10 to 10), solve(expression, x, guess), solve(expression, x, from, to) → list, or solve(A, b) for A·x = b; lhs == rhs works',
  expand: 'expand(expression) multiplies out: expand((x + 1)^2) = x^2 + 2x + 1',
  simplify: 'simplify(expression) collects terms and cancels: simplify((x^2 - 1)/(x - 1)) = x + 1',
  diff: 'diff(expression, x) exact derivative, or diff(expression, x, n) the n-th',
  factor: 'factor(expression) over the fractions: factor(x^2 - 5x + 6) = (x - 2)(x - 3)',
  limit: 'limit(expression, x, a) or limit(expression, x, a, 1 | -1) from one side; a may be inf',
  taylor: 'taylor(expression, x, a, n) Taylor polynomial of order n about x = a',
  partfrac: 'partfrac(expression, x) partial fractions: partfrac(1/(x^2 - 1), x)',
  integrate: 'integrate(expression, x) antiderivative without + C: integrate(2x cos(x^2), x) = sin(x^2)',
  odesolve: "odesolve(f, x, y, x0, y0, x1) is y(x1) when y' = f(x, y) and y(x0) = y0; for a system use lists: odesolve([v, -y], t, [y, v], 0, [1, 0], pi)",
};

const SYMBOLIC_FORMS = new Set(['expand', 'simplify', 'diff', 'factor', 'taylor', 'partfrac', 'limit', 'integrate']);

const NO_ANTIDERIVATIVE = 'No antiderivative found; integral(expression, x, from, to) gives a number';
export function createMathSession(angle: AngleMode = 'rad'): MathSession {
  return { angle, vars: {}, fns: {} };
}

interface Ctx {
  session: MathSession;
  deg: boolean;
  complex: boolean;
  locals: Readonly<Record<string, MathValue>> | null;
  depth: number;
  /** Shared by every nested evaluation of one line. */
  budget: MathBudget;
  /** Notes about the line's answer, shared by nested evaluations (M-36). */
  notes: LineNotes;
}

interface LineNotes {
  /** A limit was estimated numerically: the answer is shown with "≈". */
  approximate: boolean;
  /** Exact text for a list answer (solve roots), matched by identity. */
  listText?: { value: MathValue; text: string };
}

/** Steps left; pass the same object to several evaluateLine calls to share one budget. */
export interface MathBudget {
  left: number;
}

function tooLong(): MathError {
  return new MathError('TooLong', 'Too long to work out: try fewer terms or a smaller range');
}

function lookupValue(name: string, ctx: Ctx): MathValue | undefined {
  if (ctx.locals !== null && hasOwn(ctx.locals, name)) return ctx.locals[name];
  if (hasOwn(ctx.session.vars, name)) return ctx.session.vars[name];
  if (name === 'ans') return ctx.session.ans;
  return lookupConstant(name);
}

function evalName(node: Extract<MathNode, { type: 'name' }>, ctx: Ctx): MathValue {
  const v = lookupValue(node.name, ctx);
  if (v !== undefined) return v;
  if (node.name === 'ans') throw new MathError('Undefined', 'No answer yet', node.pos);
  // Units and physical constants (M-38) come after variables, so m = 5 still works.
  const unit = unitQuantity(node.name);
  if (unit) return unit;
  if (lookupFunction(node.name) || hasOwn(ctx.session.fns, node.name)) {
    throw new MathError('Syntax', `${node.name} needs brackets: ${node.name}(…)`, node.pos);
  }
  throw new MathError('Undefined', `${node.name} is not defined`, node.pos);
}

/** Apply a built-in to real arguments, naming NaN / Infinity results as errors. */
export function applyBuiltin(name: string, def: MathFunctionDef, args: number[], deg: boolean): number {
  const r = callReal(def, args, deg);
  if (Number.isFinite(r)) return r;
  if (!args.every(Number.isFinite)) return r;
  if (Number.isNaN(r)) throw new MathError('Domain', `${name} is undefined there`);
  throw new MathError('Overflow', `${name} result is too large`);
}

function checkComplexResult(name: string, v: MathScalar): MathScalar {
  const [re, im] = complexParts(v);
  if (Number.isFinite(re) && Number.isFinite(im)) return v;
  if (Number.isNaN(re) || Number.isNaN(im)) throw new MathError('Domain', `${name} is undefined there`);
  throw new MathError('Overflow', `${name} result is too large`);
}

function lookupComplex(name: string) {
  return hasOwn(COMPLEX_FUNCTIONS, name) ? COMPLEX_FUNCTIONS[name] : undefined;
}

/**
 * A built-in on any values: real arguments use the real version; complex arguments, functions
 * that build a complex number, and (in complex mode) real arguments outside the real domain
 * use the complex version (AC-105).
 */
function applyScalar(name: string, def: MathFunctionDef, values: MathScalar[], ctx: Ctx): MathScalar {
  const cfn = lookupComplex(name);
  if (cfn && (def.complexResult || values.some(isComplex))) {
    return checkComplexResult(name, cfn(values, ctx.deg));
  }
  if (values.some(isComplex)) throw new MathError('Domain', `${name} needs a real number`);
  const reals = values as number[];
  const r = callReal(def, reals, ctx.deg);
  if (Number.isNaN(r) && ctx.complex && cfn && reals.every(Number.isFinite)) {
    return checkComplexResult(name, cfn(values, ctx.deg));
  }
  return applyBuiltin(name, def, reals, ctx.deg);
}

/** A built-in on values; a list argument applies it to each item: sin([0, pi]) (AC-159). */
/** `value to unit` (AC-186): only plain numbers and quantities take part. */
function convertUnits(l: MathValue, r: MathValue): MathValue {
  const ok = (v: MathValue) => typeof v === 'number' || isQuantityValue(v);
  if (!ok(l) || !ok(r)) throw new MathError('Arguments', 'to converts a value with units: 5 km to mi');
  return convertQuantity(l as number | MathQuantity, r as number | MathQuantity);
}

/**
 * Built-ins on values with units (M-38): sqrt, cbrt and abs keep units; trig takes an angle
 * (30 deg) in either mode; everything else needs a plain number.
 */
function unitCall(name: string, values: MathValue[], ctx: Ctx): MathValue | undefined {
  const q = values.find(isQuantityValue);
  if (!q) return undefined;
  if (values.length === 1) {
    if (name === 'sqrt') return vPow(q, 0.5, false);
    if (name === 'cbrt') return vPow(q, 1 / 3, false);
    if (name === 'abs') return isQuantityValue(q) && q.si < 0 ? vNeg(q) : q;
    const angle = angleOrNull(q, ctx.deg);
    if (angle !== null) return applyAngle(name, angle, ctx);
  }
  throw new MathError('Arguments', `${name} needs a plain number, not ${formatFor(ctx.session, q)}`);
}

function applyAngle(name: string, x: number, ctx: Ctx): MathValue {
  const def = lookupFunction(name);
  if (!def) throw new MathError('Undefined', `${name} is not defined`);
  return applyAny(name, def, [x], ctx);
}

function applyAny(name: string, def: MathFunctionDef, values: MathValue[], ctx: Ctx): MathValue {
  const withUnits = unitCall(name, values, ctx);
  if (withUnits !== undefined) return withUnits;
  if (values.every(isScalar)) return applyScalar(name, def, values, ctx);
  const bad = values.find((v) => isMatrix(v) || isExpr(v));
  if (bad) {
    if (isExpr(bad)) throw new MathError('Arguments', `${name}(${bad.text}) needs a number: wrap the line in simplify(…)`);
    throw new MathError('Arguments', `${name} needs numbers or lists, not a matrix`);
  }
  let n = -1;
  for (const v of values) {
    if (!isList(v)) continue;
    if (n >= 0 && v.items.length !== n) throw new MathError('Arguments', `${name}: lists of different lengths`);
    n = v.items.length;
  }
  const out: MathScalar[] = [];
  for (let k = 0; k < n; k++) {
    out.push(applyScalar(name, def, values.map((v) => (isList(v) ? v.items[k]! : (v as MathScalar))), ctx));
  }
  return makeList(out);
}

/** Apply a one-argument scalar operation to a number or to each item of a list. */
function mapValue(v: MathValue, what: string, f: (x: MathScalar) => MathScalar): MathValue {
  if (isScalar(v)) return f(v);
  if (isList(v)) return makeList(v.items.map(f));
  throw new MathError('Arguments', `${what} needs a number or a list, not a matrix`);
}

function arityMessage(name: string, min: number, max: number): string {
  const n = min === max ? `${min}` : `${min} or ${max}`;
  return `${name} takes ${n} argument${max === 1 ? '' : 's'}`;
}

// --- special forms: an argument is an expression in a named variable ---

function variableName(node: MathNode | undefined, fn: string): string {
  if (node?.type !== 'name') throw new MathError('Arguments', `${fn}: the second argument must be a variable name, such as x or k`);
  return node.name;
}

function realArg(node: MathNode, ctx: Ctx, what: string): number {
  return toReal(evalNode(node, ctx), what);
}

/**
 * (t) => the expression with `variable` = t, as a plain number for the numeric tools. A value
 * the expression cannot take there is NaN (a gap), as on a graph; running out of budget stops.
 */
function closureOf(body: MathNode, variable: string, ctx: Ctx): CompiledFn {
  // "lhs == rhs" at the top means lhs − rhs = 0 (solve).
  const node: MathNode =
    body.type === 'binary' && body.op === '==' ? { type: 'binary', op: '-', left: body.left, right: body.right } : body;
  return (t: number) => {
    try {
      const v = evalNode(node, { ...ctx, locals: { ...(ctx.locals ?? {}), [variable]: t } });
      return typeof v === 'number' ? v : NaN;
    } catch (e) {
      if (e instanceof MathError && e.kind !== 'TooLong') return NaN;
      throw e;
    }
  };
}

/** odesolve(f, x, y, x0, y0, x1) (M-41): y(x1) by adaptive RK45; lists for a system. */
function evalOdeSolve(a: readonly MathNode[], ctx: Ctx): MathValue {
  const x = variableName(a[1], 'odesolve');
  const yNode = a[2]!;
  const names =
    yNode.type === 'list' ? yNode.items.map((n) => variableName(n, 'odesolve')) : [variableName(yNode, 'odesolve')];
  if (names.length === 0) throw new MathError('Arguments', 'odesolve needs at least one unknown');
  if (new Set([x, ...names]).size !== names.length + 1) throw new MathError('Arguments', 'odesolve: the variable and the unknowns need different names');
  const x0 = realArg(a[3]!, ctx, 'x0');
  const y0v = evalNode(a[4]!, ctx);
  const y0 = yNode.type === 'list' ? (isList(y0v) ? y0v.items.map((v) => toReal(v, 'y0')) : []) : [toReal(y0v, 'y0')];
  if (y0.length !== names.length) throw new MathError('Arguments', `odesolve: y0 needs ${names.length} starting value${names.length === 1 ? '' : 's'}, one per unknown`);
  const x1 = realArg(a[5]!, ctx, 'x1');
  const fNode = a[0]!;
  const rhs: OdeRhs = (t, y) => {
    const locals: Record<string, MathValue> = { ...(ctx.locals ?? {}), [x]: t };
    names.forEach((n, i) => (locals[n] = y[i]!));
    let v: MathValue;
    try {
      v = evalNode(fNode, { ...ctx, locals });
    } catch (e) {
      if (e instanceof MathError && e.kind !== 'TooLong') return names.map(() => NaN);
      throw e;
    }
    if (typeof v === 'number') return names.length === 1 ? [v] : names.map(() => NaN);
    if (isList(v) && v.items.length === names.length) return v.items.map((u) => (typeof u === 'number' ? u : NaN));
    throw new MathError('Arguments', `odesolve: f must give ${names.length === 1 ? 'a number' : `a list of ${names.length} numbers`}`);
  };
  const y = odeAt(rhs, x0, y0, x1);
  return yNode.type === 'list' ? makeList(y) : y[0]!;
}

// --- symbolic forms (M-35): expand, simplify, diff ---

/** How the symbolic layer sees names: values from the session, `keep` names stay symbols. */
function symEnv(ctx: Ctx, keep: ReadonlySet<string>): FromNodeEnv {
  const env: FromNodeEnv = {
    deg: ctx.deg,
    lookup: (name) => {
      if (keep.has(name)) return undefined;
      const v = lookupValue(name, ctx);
      if (v === undefined) return undefined;
      if (typeof v === 'number') {
        if (!Number.isFinite(v)) throw new NotSymbolic(`${name} has no exact form`);
        return casNum(qFromStored(v));
      }
      if (isExpr(v)) return fromNode(parseExpression(v.text), env);
      throw new MathError('Arguments', `${name} is a ${isComplex(v) ? 'complex number' : v.kind}; algebra needs real values`);
    },
    userFunction: (name) => (hasOwn(ctx.session.fns, name) ? ctx.session.fns[name] : undefined),
    special: (name, args, outer) => {
      if (SYMBOLIC_FORMS.has(name)) return symbolicCall(name, args, ctx, outer, keep);
      if (name === 'integral') return symbolicIntegral(args, ctx, keep);
      return undefined;
    },
  };
  return env;
}

function symbolicCall(name: string, args: readonly MathNode[], ctx: Ctx, env: FromNodeEnv, keep: ReadonlySet<string>): Sym {
  const usage = () => new MathError('Arguments', SPECIAL_FORMS[name]!);
  if (name === 'factor') {
    if (args.length !== 1) throw usage();
    return casFactor(fromNode(args[0]!, env));
  }
  if (name === 'partfrac' || name === 'taylor' || name === 'limit') return calculusCall(name, args, ctx, keep, usage);
  if (name === 'integrate') {
    if (args.length !== 2) throw usage();
    return indefinite(args, ctx, keep);
  }
  if (name !== 'diff') {
    if (args.length !== 1) throw usage();
    const s = fromNode(args[0]!, env);
    return name === 'expand' ? casExpand(s) : casSimplify(s);
  }
  if (args.length < 2 || args.length > 3) throw usage();
  const v = variableName(args[1], 'diff');
  let n = 1;
  if (args.length === 3) {
    n = realArg(args[2]!, ctx, 'The order');
    if (!Number.isInteger(n) || n < 0 || n > 20) throw new MathError('Arguments', 'diff order is a whole number from 0 to 20');
  }
  let s = fromNode(args[0]!, symEnv(ctx, new Set([...keep, v])));
  for (let k = 0; k < n; k++) s = casSimplify(casDiff(s, v, ctx.deg));
  // Inside f(x) = diff(…) or a graph, x has a value: put it in now.
  if (!keep.has(v)) {
    const at = lookupValue(v, ctx);
    if (typeof at === 'number') s = substitute(s, new Map([[v, casNum(qFromStored(at))]]), ctx.deg);
  }
  return s;
}

/** integrate(expr, x) (AC-180 to AC-183): checked by differentiating (AC-185). */
function indefinite(args: readonly MathNode[], ctx: Ctx, keep: ReadonlySet<string>): Sym {
  const v = variableName(args[1], 'integrate');
  const s = fromNode(args[0]!, symEnv(ctx, new Set([...keep, v])));
  const F = antiderivative(s, v, ctx.deg);
  if (!F) throw new MathError('Domain', NO_ANTIDERIVATIVE);
  // Inside f(x) = integrate(…) or a graph, x has a value: put it in now (as diff does).
  if (!keep.has(v)) {
    const at = lookupValue(v, ctx);
    if (typeof at === 'number') return substitute(F, new Map([[v, casNum(qFromStored(at))]]), ctx.deg);
  }
  return F;
}

/**
 * integral(expr, x) is integrate; integral(expr, x, a, b) is F(b) − F(a) when an
 * antiderivative is found (AC-184). The caller checks it against the numeric integral.
 */
function symbolicIntegral(args: readonly MathNode[], ctx: Ctx, keep: ReadonlySet<string>): Sym {
  if (args.length === 2) return indefinite(args, ctx, keep);
  if (args.length !== 4) throw new MathError('Arguments', SPECIAL_FORMS['integral']!);
  const v = variableName(args[1], 'integral');
  const F = indefinite(args.slice(0, 2), ctx, new Set([...keep, v]));
  const outer = symEnv(ctx, keep);
  const at = (n: MathNode) => substitute(F, new Map([[v, fromNode(n, outer)]]), ctx.deg);
  return casSimplify(casSub(at(args[3]!), at(args[2]!)));
}

/** partfrac, taylor and an exact limit: the variable stays a symbol in the expression. */
function calculusCall(name: string, args: readonly MathNode[], ctx: Ctx, keep: ReadonlySet<string>, usage: () => MathError): Sym {
  const want = name === 'partfrac' ? [2, 2] : name === 'taylor' ? [4, 4] : [3, 4];
  if (args.length < want[0]! || args.length > want[1]!) throw usage();
  const v = variableName(args[1], name);
  const outer = symEnv(ctx, keep);
  const s = fromNode(args[0]!, symEnv(ctx, new Set([...keep, v])));
  if (name === 'partfrac') return casPartfrac(s, v);
  if (name === 'taylor') {
    const n = realArg(args[3]!, ctx, 'The order');
    return casTaylor(s, v, fromNode(args[2]!, outer), n, ctx.deg);
  }
  const r = limitOf(s, v, args, ctx, outer);
  if (r.approximate || typeof r.value === 'number') throw new NotSymbolic('This limit has no exact form');
  return r.value;
}

function limitOf(s: Sym, v: string, args: readonly MathNode[], ctx: Ctx, outer: FromNodeEnv) {
  let dir = 0;
  if (args.length === 4) {
    dir = realArg(args[3]!, ctx, 'The side');
    if (dir !== 1 && dir !== -1) throw new MathError('Arguments', 'The side is 1 (from above) or -1 (from below)');
  }
  const at = realArg(args[2]!, ctx, 'The point');
  if (Number.isNaN(at)) throw new MathError('Domain', 'The point is undefined');
  const a: number | Sym = Number.isFinite(at) ? fromNode(args[2]!, outer) : at;
  return casLimit(s, v, a, dir, ctx.deg);
}

/** limit(…) as the line's value: a numeric estimate is marked approximate (AC-176). */
function evalLimit(node: Extract<MathNode, { type: 'call' }>, ctx: Ctx): MathValue {
  const a = node.args;
  if (a.length < 3 || a.length > 4) throw new MathError('Arguments', SPECIAL_FORMS['limit']!, node.pos);
  return withCasBudget(ctx.budget, () => {
    const v = variableName(a[1], 'limit');
    const s = fromNode(a[0]!, symEnv(ctx, new Set([v])));
    const r = limitOf(s, v, a, ctx, symEnv(ctx, new Set()));
    if (r.approximate) ctx.notes.approximate = true;
    if (typeof r.value === 'number') return r.value;
    return symResult(r.value, ctx);
  });
}

/** solve(equation, x) looks for roots that are not a polynomial's from -10 to 10. */
const SOLVE_RANGE = 10;

/** solve(equation, x) (AC-175): exact roots of a polynomial, numeric ones otherwise. */
function evalSolveSymbolic(node: Extract<MathNode, { type: 'call' }>, ctx: Ctx, v: string): MathValue {
  const body = node.args[0]!;
  const eq: MathNode = body.type === 'binary' && body.op === '==' ? { type: 'binary', op: '-', left: body.left, right: body.right } : body;
  const roots = withCasBudget(ctx.budget, () => {
    try {
      const s = fromNode(eq, symEnv(ctx, new Set([v])));
      return freeSymbols(s).size <= 1 && [...freeSymbols(s)].every((n) => n === v) ? polynomialRoots(s, v) : null;
    } catch (e) {
      if (e instanceof MathError && e.kind !== 'TooLong') return null;
      throw e;
    }
  });
  if (!roots) return makeList(solveInRange(closureOf(body, v, ctx), -SOLVE_RANGE, SOLVE_RANGE));
  const values: MathScalar[] = [];
  const texts: string[] = [];
  for (const r of roots.exact) {
    values.push(casToNumber(r, ctx.deg));
    texts.push(casToText(r));
  }
  let allExact = true;
  const others: MathScalar[] = [];
  for (const p of roots.numeric) {
    allExact = false;
    const desc = p.map((c) => Number(c.n) / Number(c.d)).reverse();
    // Every real root lies within Cauchy's bound 1 + max|aᵢ/aₙ|.
    const bound = 1 + Math.max(...desc.slice(1).map((c) => Math.abs(c / desc[0]!)));
    const found =
      desc.length - 1 <= POLY_MAX_DEGREE ? polyRoots(desc) : solveInRange((t) => desc.reduce((acc, c) => acc * t + c, 0), -bound, bound);
    for (const z of found) {
      if (typeof z === 'number') others.push(z);
      else if (Math.abs(z.im) < 1e-12 * Math.max(1, Math.abs(z.re))) others.push(z.re);
      else if (ctx.complex) others.push(z);
    }
  }
  if (ctx.complex) {
    for (const p of roots.complexQuadratics) {
      allExact = false;
      for (const z of polyRoots(p.map((c) => Number(c.n) / Number(c.d)).reverse())) others.push(z);
    }
  }
  const all = [...values, ...others];
  const re = (z: MathScalar) => (typeof z === 'number' ? z : z.re);
  const order = all.map((z, k) => ({ z, k })).sort((x, y) => re(x.z) - re(y.z) || x.k - y.k);
  const list = makeList(order.map((o) => o.z));
  if (allExact && texts.length > 0) {
    ctx.notes.listText = { value: list, text: `[${order.map((o) => texts[o.k]!).join(', ')}]` };
  }
  return list;
}

/**
 * F(b) − F(a) as a number when it agrees with the numeric integral (AC-184): the numeric
 * answer guards against an antiderivative that jumps inside [a, b], such as ln|x| across 0.
 */
function exactIntegral(args: readonly MathNode[], ctx: Ctx, numeric: number): number | null {
  try {
    return withCasBudget(ctx.budget, () => {
      const x = casToNumber(symbolicIntegral(args, ctx, new Set()), ctx.deg);
      return Number.isFinite(x) && Math.abs(x - numeric) <= 1e-6 * Math.max(1, Math.abs(numeric)) ? x : null;
    });
  } catch (e) {
    if (e instanceof MathError && e.kind !== 'TooLong') return null;
    throw e;
  }
}

function symResult(s: Sym, ctx: Ctx): MathValue {
  if (freeSymbols(s).size > 0) return { kind: 'expr', text: casToText(s) };
  const x = casToNumber(s, ctx.deg);
  if (Number.isNaN(x)) throw new MathError('Domain', 'The result is undefined');
  if (!Number.isFinite(x)) throw new MathError('Overflow', 'The result is too large');
  return x;
}

function evalSymbolic(node: Extract<MathNode, { type: 'call' }>, ctx: Ctx): MathValue {
  return withCasBudget(ctx.budget, () => {
    const env = symEnv(ctx, new Set());
    return symResult(symbolicCall(node.name, node.args, ctx, env, new Set()), ctx);
  });
}

/** Longest exact answer shown in place of the decimal. */
const EXACT_TEXT_MAX = 40;

/**
 * Exact mode (AC-168, AC-169): the line's answer as a fraction, root or multiple of π when it
 * is one, else null (the decimal is shown). The exact form must agree with the decimal.
 */
/** True when the tree has a whole-number literal past 2^53, which a double can't hold exactly. */
function hasUnsafeIntegerLiteral(node: unknown): boolean {
  if (node === null || typeof node !== 'object') return false;
  if (Array.isArray(node)) return node.some(hasUnsafeIntegerLiteral);
  const n = node as { type?: unknown; value?: unknown };
  if (n.type === 'num' && typeof n.value === 'number') {
    return Number.isInteger(n.value) && Math.abs(n.value) > Number.MAX_SAFE_INTEGER;
  }
  return Object.values(node).some(hasUnsafeIntegerLiteral);
}

function exactText(node: MathNode, ctx: Ctx, value: MathValue): string | null {
  if (typeof value !== 'number') return null;
  // 123456789012345678 was already rounded when it was read: don't present it as exact.
  if (hasUnsafeIntegerLiteral(node)) return null;
  try {
    return withCasBudget(ctx.budget, () => {
      let s = fromNode(node, symEnv(ctx, new Set()));
      if (!isExactConstant(s)) s = casSimplify(s); // (1 + √2)^2 = 2√2 + 3
      if (!isExactConstant(s)) return null;
      const x = casToNumber(s, ctx.deg);
      if (!(Math.abs(x - value) <= 1e-9 * Math.max(1, Math.abs(value)))) return null;
      const text = casToText(s);
      // (1000001/1000000)^1000000 is exact but no help: show the decimal instead.
      return text.length > EXACT_TEXT_MAX ? null : text;
    });
  } catch (e) {
    // tan(π/2), 1/cos(π/2): floating point gives ~1.6e16 where the exact form proves there
    // is no value. Show the CAS's error instead of a huge wrong number. Only for a huge
    // decimal, so a CAS limitation never turns an ordinary answer into an error.
    if (
      e instanceof MathError &&
      (e.kind === 'Domain' || e.kind === 'DivideByZero') &&
      Math.abs(value) > POLE_MAGNITUDE
    ) {
      throw e;
    }
    if (e instanceof MathError) return null;
    throw e;
  }
}

/** A decimal this large next to an exact-mode Domain or DivideByZero error is a pole. */
const POLE_MAGNITUDE = 1e12;

function evalSpecial(node: Extract<MathNode, { type: 'call' }>, ctx: Ctx): MathValue {
  if (node.name === 'limit') return evalLimit(node, ctx);
  if (SYMBOLIC_FORMS.has(node.name)) return evalSymbolic(node, ctx);
  const a = node.args;
  const name = node.name;
  const arity = (ok: boolean, text: string) => {
    if (!ok) throw new MathError('Arguments', `${name} takes ${text}: ${SPECIAL_FORMS[name]}`, node.pos);
  };
  switch (name) {
    case 'if': {
      arity(a.length === 3, '3 arguments');
      const c = evalNode(a[0]!, ctx);
      if (!isScalar(c) || isComplex(c)) throw new MathError('Arguments', 'if needs a real condition', node.pos);
      if (Number.isNaN(c)) throw new MathError('Domain', 'The condition is undefined', node.pos);
      return evalNode(c !== 0 ? a[1]! : a[2]!, ctx);
    }
    case 'sum':
    case 'prod': {
      arity(a.length === 1 || a.length === 4, '1 or 4 arguments');
      if (a.length === 1) return name === 'sum' ? sumList(evalNode(a[0]!, ctx)) : prodList(evalNode(a[0]!, ctx));
      const v = variableName(a[1], name);
      const f = closureOf(a[0]!, v, ctx);
      const from = realArg(a[2]!, ctx, 'from');
      const to = realArg(a[3]!, ctx, 'to');
      return name === 'sum' ? sumRange(f, from, to) : productRange(f, from, to);
    }
    case 'deriv': {
      arity(a.length === 3, '3 arguments');
      const f = closureOf(a[0]!, variableName(a[1], name), ctx);
      return derivativeAt(f, realArg(a[2]!, ctx, 'the point'));
    }
    case 'integral': {
      arity(a.length === 2 || a.length === 4, '2 or 4 arguments');
      if (a.length === 2) return withCasBudget(ctx.budget, () => symResult(symbolicIntegral(a, ctx, new Set()), ctx));
      const f = closureOf(a[0]!, variableName(a[1], name), ctx);
      const numeric = integrate(f, realArg(a[2]!, ctx, 'from'), realArg(a[3]!, ctx, 'to'));
      return exactIntegral(a, ctx, numeric) ?? numeric;
    }
    case 'odesolve':
      arity(a.length === 6, '6 arguments');
      return evalOdeSolve(a, ctx);
    case 'solve': {
      arity(a.length >= 2 && a.length <= 4, '2, 3 or 4 arguments');
      if (a.length === 2) {
        // solve(equation, x) when x names no list or matrix; else solve(A, b) for A·x = b.
        if (a[1]!.type === 'name') {
          const bound = lookupValue(a[1]!.name, ctx);
          if (bound === undefined || typeof bound === 'number') return evalSolveSymbolic(node, ctx, a[1]!.name);
        }
        return COLLECTION_FUNCTIONS['linsolve']!.fn([evalNode(a[0]!, ctx), evalNode(a[1]!, ctx)]);
      }
      const f = closureOf(a[0]!, variableName(a[1], name), ctx);
      if (a.length === 3) return solveFromGuess(f, realArg(a[2]!, ctx, 'the guess'));
      return makeList(solveInRange(f, realArg(a[2]!, ctx, 'from'), realArg(a[3]!, ctx, 'to')));
    }
  }
  throw new MathError('Undefined', `${name} is not defined`, node.pos);
}

function evalCollectionCall(node: Extract<MathNode, { type: 'call' }>, ctx: Ctx): MathValue {
  const def = COLLECTION_FUNCTIONS[node.name]!;
  if (node.args.length < def.min || node.args.length > def.max) {
    throw new MathError('Arguments', arityMessage(node.name, def.min, def.max), node.pos);
  }
  return def.fn(
    node.args.map((n) => evalNode(n, ctx)),
    { deg: ctx.deg },
  );
}

function evalCall(node: Extract<MathNode, { type: 'call' }>, ctx: Ctx): MathValue {
  if (hasOwn(SPECIAL_FORMS, node.name)) return evalSpecial(node, ctx);
  if (hasOwn(COLLECTION_FUNCTIONS, node.name)) return evalCollectionCall(node, ctx);
  const builtin = lookupFunction(node.name);
  if (builtin) {
    if (node.args.length < builtin.min || node.args.length > builtin.max) {
      throw new MathError('Arguments', arityMessage(node.name, builtin.min, builtin.max), node.pos);
    }
    const values = node.args.map((a) => evalNode(a, ctx));
    return applyAny(node.name, builtin, values, ctx);
  }
  if (hasOwn(ctx.session.fns, node.name)) {
    const fn = ctx.session.fns[node.name]!;
    if (node.args.length !== fn.params.length) {
      throw new MathError('Arguments', arityMessage(node.name, fn.params.length, fn.params.length), node.pos);
    }
    if (ctx.depth >= MAX_CALL_DEPTH) {
      throw new MathError('TooDeep', `${node.name} calls itself too deeply`, node.pos);
    }
    const locals: Record<string, MathValue> = {};
    fn.params.forEach((p, k) => {
      locals[p] = evalNode(node.args[k]!, ctx);
    });
    return evalNode(fn.body, { ...ctx, locals, depth: ctx.depth + 1 });
  }
  // "x(2)" or "pi(2)" with a value in front of a bracket is implicit multiplication.
  const v = lookupValue(node.name, ctx);
  if (v !== undefined && node.args.length === 1) return vMul(v, evalNode(node.args[0]!, ctx));
  throw new MathError('Undefined', `${node.name} is not defined`, node.pos);
}

function evalList(node: Extract<MathNode, { type: 'list' }>, ctx: Ctx): MathValue {
  const items = node.items.map((n) => evalNode(n, ctx));
  if (items.length > 0 && items.every(isList)) {
    // [[1, 2], [3, 4]] is a matrix: rows of real numbers, all the same length.
    const rows = items.map((r) => r.items.map((x) => toReal(x, 'A matrix entry')));
    checkMatrix(rows, 'The matrix');
    return makeMatrix(rows);
  }
  const scalars: MathScalar[] = [];
  for (const v of items) {
    if (!isScalar(v)) throw new MathError('Arguments', `A list holds numbers, not a ${kindName(v)}`, node.pos);
    scalars.push(v);
  }
  return makeList(scalars);
}

function evalIndex(node: Extract<MathNode, { type: 'index' }>, ctx: Ctx): MathValue {
  const target = evalNode(node.target, ctx);
  const k = toReal(evalNode(node.index, ctx), 'An index');
  const size = isList(target) ? target.items.length : isMatrix(target) ? target.rows.length : -1;
  if (size < 0) throw new MathError('Arguments', 'Only a list or a matrix has items: [1, 2, 3][2] is 2', node.pos);
  if (!Number.isInteger(k) || k < 1 || k > size) {
    throw new MathError('Arguments', `Index ${k} is outside 1 to ${size}`, node.pos);
  }
  if (isList(target)) return target.items[k - 1]!;
  return makeList((target as MathMatrix).rows[k - 1]!.slice());
}

function evalNode(node: MathNode, ctx: Ctx): MathValue {
  if (--ctx.budget.left < 0) throw tooLong();
  switch (node.type) {
    case 'num':
      return node.value;
    case 'name':
      return evalName(node, ctx);
    case 'neg':
      return vNeg(evalNode(node.arg, ctx));
    case 'binary': {
      const l = evalNode(node.left, ctx);
      const r = evalNode(node.right, ctx);
      switch (node.op) {
        case '+':
          return vAdd(l, r);
        case '-':
          return vSub(l, r);
        case '*':
          return vMul(l, r);
        case '/':
          return vDiv(l, r);
        case '^':
          return vPow(l, r, ctx.complex);
        case '∠':
          return fromPolar(toReal(l, '∠'), toReal(r, '∠'), ctx.deg);
        case 'to':
          return convertUnits(l, r);
        default:
          return vCompare(node.op, l, r);
      }
    }
    case 'postfix': {
      const v = evalNode(node.arg, ctx);
      if (node.op === '%') return vDiv(v, 100);
      if (node.op === '°') return ctx.deg ? v : vMul(v, Math.PI / 180);
      const fact = lookupFunction('factorial')!;
      return mapValue(v, '!', (x) => applyBuiltin('factorial', fact, [toReal(x, '!')], ctx.deg));
    }
    case 'call':
      return evalCall(node, ctx);
    case 'list':
      return evalList(node, ctx);
    case 'index':
      return evalIndex(node, ctx);
  }
}

// Run `fn`, turning MathError (and a JS stack overflow) into a failed result.
function capture<T>(fn: () => T): MathResult<T> {
  try {
    return { ok: true, value: fn() };
  } catch (e) {
    if (e instanceof MathError) return { ok: false, error: toErrorInfo(e) };
    if (e instanceof RangeError) {
      return { ok: false, error: { kind: 'TooDeep', message: 'Too deep to work out' } };
    }
    throw e; // a bug, not a math error: let it surface in tests
  }
}

function ctxFor(session: MathSession, angle?: AngleMode, budget: number | MathBudget = MAX_STEPS): Ctx {
  return {
    session,
    deg: (angle ?? session.angle) === 'deg',
    complex: session.complex === true,
    locals: null,
    depth: 0,
    budget: typeof budget === 'number' ? { left: budget } : budget,
    notes: { approximate: false },
  };
}

/** Evaluate an already-parsed expression. Throws MathError (for engine-internal callers). */
export function evaluateNodeIn(node: MathNode, session: MathSession, locals?: Record<string, MathValue>): MathValue {
  return evalNode(node, { ...ctxFor(session), locals: locals ?? null });
}

/** Evaluate one expression (no "="). Reads the session if given; never changes it. */
export function evaluateMath(src: string, opts: MathEvalOptions = {}): MathResult<MathValue> {
  const session = opts.session ?? createMathSession();
  return capture(() => evalNode(parseExpression(src, opts), ctxFor(session, opts.angle, opts.maxSteps)));
}

/** Built-in functions, constants, list functions and special forms: names a user cannot take. */
export function isCalculatorName(name: string): boolean {
  return name === 'to' || isReservedName(name) || hasOwn(COLLECTION_FUNCTIONS, name) || hasOwn(SPECIAL_FORMS, name);
}

function checkAssignable(name: string): void {
  if (isCalculatorName(name)) throw new MathError('Syntax', `${name} is a built-in name`);
}

function without<T>(rec: Readonly<Record<string, T>>, name: string): Record<string, T> {
  const copy = { ...rec };
  delete copy[name];
  return copy;
}

function answerText(session: MathSession, expr: MathNode, ctx: Ctx, value: MathValue): string {
  if (session.exact) {
    if (ctx.notes.listText?.value === value) return ctx.notes.listText.text;
    if (!ctx.notes.approximate) {
      const t = exactText(expr, ctx, value);
      if (t !== null) return t;
    }
  }
  return formatFor(session, value);
}

/**
 * Evaluate one calculator line (AC-88): "expr", "a = expr" or "f(x) = expr".
 * Values and assignments set `ans`. On error the session comes back unchanged (AC-89).
 */
export function evaluateLine(session: MathSession, src: string, budget: number | MathBudget = MAX_STEPS): MathLineResult {
  const result = capture((): { outcome: MathLineOutcome; next: MathSession } => {
    const stmt = parseStatement(src);
    const ctx = ctxFor(session, undefined, budget);
    if (stmt.type === 'expr') {
      const value = evalNode(stmt.expr, ctx);
      const text = answerText(session, stmt.expr, ctx, value);
      const outcome: MathLineOutcome = { kind: 'value', value, text };
      if (ctx.notes.approximate) outcome.approximate = true;
      return { outcome, next: { ...session, ans: value } };
    }
    checkAssignable(stmt.name);
    if (stmt.type === 'assign') {
      const value = evalNode(stmt.expr, ctx);
      const next: MathSession = {
        ...session,
        vars: { ...session.vars, [stmt.name]: value },
        fns: without(session.fns, stmt.name),
        ans: value,
      };
      const text = answerText(session, stmt.expr, ctx, value);
      const outcome: MathLineOutcome = { kind: 'assign', name: stmt.name, value, text };
      if (ctx.notes.approximate) outcome.approximate = true;
      return { outcome, next };
    }
    stmt.params.forEach(checkAssignable);
    const fn: MathUserFunction = { params: stmt.params, body: stmt.body, text: src.trim() };
    const next: MathSession = {
      ...session,
      vars: without(session.vars, stmt.name),
      fns: { ...session.fns, [stmt.name]: fn },
    };
    return { outcome: { kind: 'define', name: stmt.name, params: stmt.params, text: fn.text }, next };
  });
  if (!result.ok) return { result, session };
  return { result: { ok: true, value: result.value.outcome }, session: result.value.next };
}

/** A value as this session shows it (complex in rectangular or polar form). */
export function formatFor(session: MathSession, value: MathValue): string {
  return formatValue(value, undefined, { form: session.complexForm ?? 'rect', deg: session.angle === 'deg' });
}

/** The same session with a different angle mode. */
export function withAngle(session: MathSession, angle: AngleMode): MathSession {
  return { ...session, angle };
}
