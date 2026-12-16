// packages/forge-sdk/src/math/compile.ts
// Turns an expression into a plain (x) => number for plotting and numeric tools. Built once,
// called thousands of times: closures only, constant parts folded at compile time, user
// functions inlined, no allocation per call. Outside a function's domain the result is NaN
// (a gap in the curve) and division by zero gives ±Infinity, as in JS; the evaluator is the
// place that names those errors.

import type { MathNode } from './ast';
import { MathError, toErrorInfo } from './errors';
import { callReal, factorial, hasOwn, lookupConstant, lookupFunction } from './functions';
import { COLLECTION_FUNCTIONS } from './collections';
import { MAX_CALL_DEPTH, SPECIAL_FORMS, createMathSession, evaluateNodeIn, type MathResult, type MathSession } from './evaluate';
import { parseExpression } from './parser';
import type { MathValue } from './values';

export type CompiledFn = (x: number) => number;

interface Compiled {
  f: CompiledFn;
  /** True when the value does not depend on the variable. */
  constant: boolean;
}

interface Env {
  session: MathSession;
  deg: boolean;
  /** The plotted variable plus inlined user-function parameters. */
  bound: ReadonlyMap<string, Compiled>;
  depth: number;
}

function realOrError(v: MathValue, name: string): number {
  if (typeof v === 'number') return v;
  const what = v.kind === 'complex' ? 'complex' : `a ${v.kind}`;
  throw new MathError('Domain', `${name} is ${what}; graphs need real values`);
}

/**
 * Lists, indexing, list functions and sum/deriv/integral/solve (M-33) go through the evaluator
 * at each point, with the bound names set; anything that is not a real number there is a gap.
 * Slower than a closure, but a graph of mean([x, 1]) or sum(k, k, 1, x) still draws.
 */
function viaEvaluator(node: MathNode, env: Env): Compiled {
  const names = [...env.bound.entries()];
  const session = env.session;
  return {
    constant: false,
    f: (x) => {
      const locals: Record<string, MathValue> = {};
      for (const [n, c] of names) locals[n] = c.f(x);
      try {
        const v = evaluateNodeIn(node, session, locals);
        return typeof v === 'number' ? v : NaN;
      } catch (e) {
        if (e instanceof MathError) return NaN;
        throw e;
      }
    },
  };
}

function compare(op: string, a: CompiledFn, b: CompiledFn): CompiledFn {
  const test = (l: number, r: number): boolean =>
    op === '<' ? l < r : op === '<=' ? l <= r : op === '>' ? l > r : op === '>=' ? l >= r : op === '==' ? l === r : l !== r;
  return (x) => {
    const l = a(x);
    const r = b(x);
    return Number.isNaN(l) || Number.isNaN(r) ? NaN : test(l, r) ? 1 : 0;
  };
}

function fold(f: CompiledFn, constant: boolean): Compiled {
  if (!constant) return { f, constant };
  const c = f(0);
  return { f: () => c, constant: true };
}

function nameValue(name: string, env: Env, pos: number): Compiled {
  const b = env.bound.get(name);
  if (b) return b;
  const s = env.session;
  const v = hasOwn(s.vars, name) ? s.vars[name] : name === 'ans' ? s.ans : lookupConstant(name);
  if (v === undefined) throw new MathError('Undefined', `${name} is not defined`, pos);
  const c = realOrError(v, name);
  return { f: () => c, constant: true };
}

function binary(op: string, l: Compiled, r: Compiled): Compiled {
  const a = l.f;
  const b = r.f;
  const constant = l.constant && r.constant;
  switch (op) {
    case '+':
      return fold((x) => a(x) + b(x), constant);
    case '-':
      return fold((x) => a(x) - b(x), constant);
    case '*':
      return fold((x) => a(x) * b(x), constant);
    case '/':
      return fold((x) => a(x) / b(x), constant);
    case 'to': // units (M-38) are not graphed
    case '∠':
      // r∠θ is a complex number; a graph plots real values only.
      return { f: () => NaN, constant: true };
    case '^':
      return fold((x) => Math.pow(a(x), b(x)), constant);
    default:
      // Comparisons: 1 or 0, so if(x < 0, -x, x^2) and (x > 1) * x graph as pieces.
      return fold(compare(op, a, b), constant);
  }
}

function compileCall(node: Extract<MathNode, { type: 'call' }>, env: Env): Compiled {
  if ((hasOwn(SPECIAL_FORMS, node.name) && node.name !== 'if') || hasOwn(COLLECTION_FUNCTIONS, node.name)) {
    return viaEvaluator(node, env);
  }
  const args = node.args.map((a) => compileNode(a, env));
  const constant = args.every((a) => a.constant);
  const builtin = lookupFunction(node.name);
  if (builtin) {
    if (args.length < builtin.min || args.length > builtin.max) {
      throw new MathError('Arguments', `${node.name} takes ${builtin.min}–${builtin.max} arguments`, node.pos);
    }
    const deg = env.deg;
    if (builtin.complexResult) return { f: () => NaN, constant: true };
    const folds = constant && !builtin.volatile;
    if (builtin.implN || !builtin.impl || args.length === 0) {
      const fs = args.map((a) => a.f);
      const def = builtin;
      return fold((x) => callReal(def, fs.map((g) => g(x)), deg), folds);
    }
    const impl = builtin.impl;
    const fa = args[0]!.f;
    if (args.length === 1) {
      const dflt = builtin.defaultB ?? NaN;
      return fold((x) => impl(fa(x), dflt, deg), folds);
    }
    const fb = args[1]!.f;
    return fold((x) => impl(fa(x), fb(x), deg), folds);
  }
  if (hasOwn(env.session.fns, node.name)) {
    const fn = env.session.fns[node.name]!;
    if (args.length !== fn.params.length) {
      throw new MathError('Arguments', `${node.name} takes ${fn.params.length} arguments`, node.pos);
    }
    if (env.depth >= MAX_CALL_DEPTH) {
      throw new MathError('TooDeep', `${node.name} calls itself too deeply`, node.pos);
    }
    // Inline: the body sees its parameters bound to the argument closures. User functions
    // read only their parameters and session globals, never the caller's locals.
    const bound = new Map<string, Compiled>();
    fn.params.forEach((p, k) => bound.set(p, args[k]!));
    return compileNode(fn.body, { ...env, bound, depth: env.depth + 1 });
  }
  if (args.length === 1) {
    // "x(2)" is x times 2.
    return binary('*', nameValue(node.name, env, node.pos), args[0]!);
  }
  throw new MathError('Undefined', `${node.name} is not defined`, node.pos);
}

function compileNode(node: MathNode, env: Env): Compiled {
  switch (node.type) {
    case 'num': {
      const v = node.value;
      return { f: () => v, constant: true };
    }
    case 'name':
      return nameValue(node.name, env, node.pos);
    case 'neg': {
      const a = compileNode(node.arg, env);
      const fa = a.f;
      return fold((x) => -fa(x), a.constant);
    }
    case 'binary':
      return binary(node.op, compileNode(node.left, env), compileNode(node.right, env));
    case 'postfix': {
      const a = compileNode(node.arg, env);
      const fa = a.f;
      if (node.op === '%') return fold((x) => fa(x) / 100, a.constant);
      if (node.op === '°') return env.deg ? a : fold((x) => fa(x) * (Math.PI / 180), a.constant);
      return fold((x) => factorial(fa(x)), a.constant);
    }
    case 'call':
      return compileCall(node, env);
    case 'list':
    case 'index':
      return viaEvaluator(node, env);
  }
}

export interface CompileOptions {
  /** Name of the free variable. Default 'x'. */
  variable?: string;
  session?: MathSession;
}

/** Compile a parsed expression. Throws MathError (unknown name, wrong arguments). */
export function compileNodeToFunction(node: MathNode, opts: CompileOptions = {}): CompiledFn {
  const variable = opts.variable ?? 'x';
  const session = opts.session ?? createMathSession();
  const self: Compiled = { f: (x) => x, constant: false };
  const env: Env = { session, deg: session.angle === 'deg', bound: new Map([[variable, self]]), depth: 0 };
  return compileNode(node, env).f;
}

/** Compile text such as "x^2 - 2x" into (x) => number, or a named error. */
export function compileFunction(src: string, opts: CompileOptions = {}): MathResult<CompiledFn> {
  try {
    return { ok: true, value: compileNodeToFunction(parseExpression(src), opts) };
  } catch (e) {
    if (e instanceof MathError) return { ok: false, error: toErrorInfo(e) };
    if (e instanceof RangeError) return { ok: false, error: { kind: 'TooDeep', message: 'Too deep to work out' } };
    throw e;
  }
}

export type CompiledFn2 = (x: number, y: number) => number;

/**
 * Compile a parsed expression in two variables (M-40 implicit curves and inequalities):
 * (x, y) => number. The second variable reads a cell set before each call, so the one-variable
 * closures above are reused unchanged.
 */
export function compileNodeToFunction2(node: MathNode, opts: { variables?: [string, string]; session?: MathSession } = {}): CompiledFn2 {
  const [vx, vy] = opts.variables ?? ['x', 'y'];
  const session = opts.session ?? createMathSession();
  const cell = { y: 0 };
  const self: Compiled = { f: (x) => x, constant: false };
  const second: Compiled = { f: () => cell.y, constant: false };
  const env: Env = { session, deg: session.angle === 'deg', bound: new Map([[vx, self], [vy, second]]), depth: 0 };
  const f = compileNode(node, env).f;
  return (x, y) => {
    cell.y = y;
    return f(x);
  };
}

export type CompiledFnN = (args: ArrayLike<number>) => number;

/**
 * Compile a parsed expression in any number of variables (round 2, 3D colour by a value):
 * (args) => number, args in the order of `variables`. Like the two-variable form, the extra
 * variables read cells set before each call.
 */
export function compileNodeToFunctionN(node: MathNode, opts: { variables: readonly string[]; session?: MathSession }): CompiledFnN {
  const vars = opts.variables;
  const session = opts.session ?? createMathSession();
  const cells = new Float64Array(vars.length);
  const bound = new Map<string, Compiled>();
  vars.forEach((name, k) => {
    if (k === 0) bound.set(name, { f: (x) => x, constant: false });
    else bound.set(name, { f: () => cells[k]!, constant: false });
  });
  const env: Env = { session, deg: session.angle === 'deg', bound, depth: 0 };
  const f = compileNode(node, env).f;
  return (args) => {
    for (let k = 1; k < vars.length; k++) cells[k] = args[k] ?? NaN;
    return f(args[0] ?? NaN);
  };
}
