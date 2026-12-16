// packages/forge-sdk/src/core/calculator.ts
// Pure keypad calculator core (no platform globals, no `eval`): expression evaluation through
// the math engine (../math) plus a UI reducer so web and mobile share ALL behavior and render
// only `state.display` + a key grid. See chunk 61 plan.

import type { MathErrorKind } from '../math/errors';
import { evaluateMath } from '../math/evaluate';

export type CalcError = 'DivideByZero' | 'SyntaxError' | 'Overflow';
export type EvalResult = { ok: true; value: number } | { ok: false; error: CalcError };

export type BinaryOp = '+' | '-' | '*' | '/';
export type UnaryOp = 'neg' | 'pct' | 'sqrt' | 'sq' | 'inv';

const ok = (value: number): EvalResult => ({ ok: true, value });
const err = (error: CalcError): EvalResult => ({ ok: false, error });

// --- Evaluator -------------------------------------------------------------------------
// The keypad evaluates through Forge's math engine (AC-91: one evaluator). It keeps its old
// rules: only digits, '.', + - * /, brackets and spaces; no implicit multiplication; any
// error other than divide-by-zero or overflow reads as a syntax error.

const KEYPAD_EXPR = /^[0-9.+\-*/() ]*$/;

function isOpChar(c: string | undefined): boolean {
  return c !== undefined && '+-*/'.includes(c);
}

function toCalcError(kind: MathErrorKind): CalcError {
  if (kind === 'DivideByZero') return 'DivideByZero';
  if (kind === 'Overflow') return 'Overflow';
  return 'SyntaxError';
}

/** Evaluate an infix expression. Pure; never throws. */
export function evaluate(expr: string): EvalResult {
  const trimmed = expr.trim();
  if (trimmed === '' || !KEYPAD_EXPR.test(trimmed)) return err('SyntaxError');
  const r = evaluateMath(trimmed, { implicitMultiplication: false });
  if (!r.ok) return err(toCalcError(r.error.kind));
  if (typeof r.value !== 'number') return err('SyntaxError');
  return ok(r.value);
}

/** Apply a unary (scientific) operation to a value. Pure; never throws. */
export function applyUnary(op: UnaryOp, v: number): EvalResult {
  let result: number;
  switch (op) {
    case 'neg':
      result = -v;
      break;
    case 'pct':
      result = v / 100;
      break;
    case 'sq':
      result = v * v;
      break;
    case 'inv':
      if (v === 0) return err('DivideByZero');
      result = 1 / v;
      break;
    case 'sqrt':
      if (v < 0) return err('SyntaxError');
      result = Math.sqrt(v);
      break;
  }
  if (!Number.isFinite(result)) return err('Overflow');
  return ok(result);
}

/** Format a result: round away floating-point dust and strip trailing zeros. */
export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return 'Error';
  return String(Number.parseFloat(n.toPrecision(12)));
}

// --- UI reducer ------------------------------------------------------------------------

export interface CalcState {
  expr: string;
  display: string;
  justEvaluated: boolean;
  error: boolean;
}

export const initialCalcState: CalcState = {
  expr: '',
  display: '0',
  justEvaluated: false,
  error: false,
};

export type CalcKey =
  | { type: 'digit'; value: string }
  | { type: 'dot' }
  | { type: 'op'; value: BinaryOp }
  | { type: 'paren'; value: '(' | ')' }
  | { type: 'equals' }
  | { type: 'clear' }
  | { type: 'back' }
  | { type: 'unary'; value: UnaryOp };

function errorLabel(e: CalcError): string {
  if (e === 'DivideByZero') return 'Cannot divide by 0';
  if (e === 'Overflow') return 'Overflow';
  return 'Error';
}

const state = (expr: string, display: string, justEvaluated = false, error = false): CalcState => ({
  expr,
  display,
  justEvaluated,
  error,
});

// Does the trailing number segment of `expr` already contain a '.'?
function trailingNumberHasDot(expr: string): boolean {
  for (let i = expr.length - 1; i >= 0; i--) {
    const c = expr[i]!; // 0 <= i < expr.length
    if (c === '.') return true;
    if (c < '0' || c > '9') return false; // hit an operator/paren
  }
  return false;
}

function inputDigit(s: CalcState, d: string): CalcState {
  if (s.error || s.justEvaluated) return state(d, d);
  const expr = s.expr + d;
  return state(expr, expr);
}

function inputDot(s: CalcState): CalcState {
  const base = s.error || s.justEvaluated ? '' : s.expr;
  if (base === '') return state('0.', '0.');
  if (trailingNumberHasDot(base)) return { ...s, justEvaluated: false };
  const expr = base + '.';
  return state(expr, expr);
}

function inputOp(s: CalcState, op: BinaryOp): CalcState {
  if (s.error) return s;
  let base = s.justEvaluated ? s.display : s.expr;
  if (base === '') base = '0';
  if (isOpChar(base[base.length - 1])) base = base.slice(0, -1);
  const expr = base + op;
  return state(expr, expr);
}

function inputParen(s: CalcState, p: '(' | ')'): CalcState {
  const base = s.error ? '' : s.justEvaluated ? s.display : s.expr;
  const expr = base + p;
  return state(expr, expr);
}

function doBack(s: CalcState): CalcState {
  if (s.error || s.justEvaluated) return initialCalcState;
  const expr = s.expr.slice(0, -1);
  return state(expr, expr === '' ? '0' : expr);
}

function doEquals(s: CalcState): CalcState {
  if (s.expr === '') return s;
  const r = evaluate(s.expr);
  if (r.ok) {
    const out = formatNumber(r.value);
    return state(out, out, true, false);
  }
  return state('', errorLabel(r.error), true, true);
}

function doUnary(s: CalcState, op: UnaryOp): CalcState {
  const src = s.error ? '0' : s.expr === '' ? s.display : s.expr;
  const base = evaluate(src);
  if (!base.ok) return state('', errorLabel(base.error), true, true);
  const r = applyUnary(op, base.value);
  if (!r.ok) return state('', errorLabel(r.error), true, true);
  const out = formatNumber(r.value);
  return state(out, out, true, false);
}

/** Reduce a key press into the next calculator state. Pure; matches useReducer's signature. */
export function applyKey(s: CalcState, key: CalcKey): CalcState {
  switch (key.type) {
    case 'digit':
      return inputDigit(s, key.value);
    case 'dot':
      return inputDot(s);
    case 'op':
      return inputOp(s, key.value);
    case 'paren':
      return inputParen(s, key.value);
    case 'equals':
      return doEquals(s);
    case 'clear':
      return initialCalcState;
    case 'back':
      return doBack(s);
    case 'unary':
      return doUnary(s, key.value);
    default:
      return s;
  }
}
