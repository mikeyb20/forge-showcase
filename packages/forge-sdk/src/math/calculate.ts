// packages/forge-sdk/src/math/calculate.ts
// One entry point for callers that are not the calculator page (AC-162): the Assistant's
// Calculate skill, scripts, tests. It takes text and returns plain JSON data, never throws,
// and reaches nothing outside the math engine (no storage, network or clock). A step budget
// stops runaway lines with a "TooLong" error.
//
//   calculate('mean([2, 4, 9])')            → { ok: true, text: '5', value: { kind: 'number', value: 5 } }
//   calculate('a = [[1,2],[3,4]]; det(a)')  → { ok: true, text: '-2', … }   (lines run in order)
//   calculate('1/0')                        → { ok: false, error: { kind: 'DivideByZero', … } }

import type { MathErrorKind } from './errors';
import { COLLECTION_FUNCTIONS } from './collections';
import {
  MAX_STEPS,
  SPECIAL_FORMS,
  createMathSession,
  evaluateLine,
  type ComplexForm,
  type MathSession,
} from './evaluate';
import { displayValue, PHYSICAL_CONSTANTS, unitText } from './units';
import { MATH_CONSTANTS, MATH_FUNCTIONS, type AngleMode } from './functions';
import type { MathScalar, MathValue } from './values';

/** Longest input accepted, in characters. */
export const CALCULATE_MAX_LENGTH = 4000;

export interface CalculateOptions {
  /** Angle mode for trig. Default: the session's, else 'rad'. */
  angle?: AngleMode;
  /** Complex mode: sqrt(-1) = i instead of a Domain error. Default: the session's, else false. */
  complex?: boolean;
  /** How complex results are written in `text`. Default 'rect' (3 + 4i). */
  complexForm?: ComplexForm;
  /** Variables and functions to start from (read only; never changed). */
  session?: MathSession;
  /** Exact answers: 1/3 + 1/6 → "1/2", sqrt(8) → "2√2" in `text` (AC-168). Default: the session's. */
  exact?: boolean;
  /** Evaluation steps allowed before a TooLong error. Default MAX_STEPS, capped at MAX_STEPS. */
  maxSteps?: number;
}

export type CalculateScalar = { kind: 'number'; value: number } | { kind: 'complex'; re: number; im: number };

export type CalculateValue =
  | CalculateScalar
  | { kind: 'list'; items: CalculateScalar[] }
  | { kind: 'matrix'; rows: number[][] }
  /** A symbolic answer with free variables: diff(x^3, x) → "3x^2" (M-35). */
  | { kind: 'expression'; text: string }
  /** A value with units (M-38): value in `unit`, which is valid input ("96.56064", "km/h"). */
  | { kind: 'quantity'; value: number; unit: string };

export type CalculateErrorKind = MathErrorKind | 'Internal';

export type CalculateResult =
  /** approximate: the answer is a numeric estimate (a limit with no exact form, AC-176). */
  | { ok: true; expression: string; text: string; value: CalculateValue; approximate?: true }
  | { ok: false; expression: string; error: { kind: CalculateErrorKind; message: string; line?: number; pos?: number } };

function scalarData(v: MathScalar): CalculateScalar {
  return typeof v === 'number' ? { kind: 'number', value: v } : { kind: 'complex', re: v.re, im: v.im };
}

function valueData(v: MathValue): CalculateValue {
  if (typeof v === 'number' || v.kind === 'complex') return scalarData(v);
  if (v.kind === 'list') return { kind: 'list', items: v.items.map(scalarData) };
  if (v.kind === 'expr') return { kind: 'expression', text: v.text };
  if (v.kind === 'quantity') return { kind: 'quantity', value: displayValue(v), unit: unitText(v.unit) };
  return { kind: 'matrix', rows: v.rows.map((r) => r.slice()) };
}

function fail(expression: string, kind: CalculateErrorKind, message: string, line?: number, pos?: number): CalculateResult {
  const error: { kind: CalculateErrorKind; message: string; line?: number; pos?: number } = { kind, message };
  if (line !== undefined) error.line = line;
  if (pos !== undefined) error.pos = pos;
  return { ok: false, expression, error };
}

/**
 * Work out `expression` and return the answer as plain data (AC-162). Several lines may be
 * joined with ";": "r = 3; pi r^2". Assignments and f(x) = … definitions apply to the lines
 * after them; the answer is the last line's. The budget is shared by all the lines.
 */
export function calculate(expression: string, options: CalculateOptions = {}): CalculateResult {
  try {
    if (typeof expression !== 'string') return fail('', 'Syntax', 'The expression must be text');
    if (expression.length > CALCULATE_MAX_LENGTH) {
      return fail(expression.slice(0, 80), 'Syntax', `The expression is longer than ${CALCULATE_MAX_LENGTH} characters`);
    }
    const base = options.session ?? createMathSession();
    let session: MathSession = {
      ...base,
      angle: options.angle ?? base.angle,
      complex: options.complex ?? base.complex === true,
      complexForm: options.complexForm ?? base.complexForm ?? 'rect',
    };
    if (options.exact ?? base.exact === true) session.exact = true;
    else delete session.exact;
    const lines = expression.split(';').map((l) => l.trim()).filter((l) => l !== '');
    if (lines.length === 0) return fail(expression, 'Syntax', 'Nothing to calculate');
    const requested = options.maxSteps ?? MAX_STEPS;
    const budget = { left: Number.isFinite(requested) && requested > 0 ? Math.min(requested, MAX_STEPS) : MAX_STEPS };
    let last: { text: string; value: MathValue | undefined; approximate?: true } = { text: '', value: undefined };
    for (const [k, line] of lines.entries()) {
      const { result, session: next } = evaluateLine(session, line, budget);
      if (!result.ok) {
        return fail(expression, result.error.kind, result.error.message, lines.length > 1 ? k + 1 : undefined, result.error.pos);
      }
      session = next;
      const o = result.value;
      last = o.kind === 'define' ? { text: o.text, value: undefined } : { text: o.text, value: o.value };
      if (o.kind !== 'define' && o.approximate) last.approximate = true;
    }
    if (last.value === undefined) return fail(expression, 'Syntax', 'The last line defines a function; add a line that uses it');
    const out: CalculateResult = { ok: true, expression, text: last.text, value: valueData(last.value) };
    if (last.approximate) out.approximate = true;
    return out;
  } catch (e) {
    return fail(typeof expression === 'string' ? expression : '', 'Internal', e instanceof Error ? e.message : 'Unexpected error');
  }
}

export interface CalculatorFunctionHelp {
  name: string;
  /** Short usage, e.g. "mean(list) average". Empty for plain one-number functions. */
  help: string;
}

/**
 * Every function name `calculate` understands, with usage for the ones that are not plain
 * f(number): for the Assistant's tool description and the calculator's help list.
 */
export function calculatorFunctions(): CalculatorFunctionHelp[] {
  const out: CalculatorFunctionHelp[] = [];
  const seen = new Set<string>();
  const add = (name: string, help: string) => {
    if (seen.has(name)) return;
    seen.add(name);
    out.push({ name, help });
  };
  for (const [name, help] of Object.entries(SPECIAL_FORMS)) add(name, help);
  for (const [name, def] of Object.entries(COLLECTION_FUNCTIONS)) add(name, def.help);
  for (const [name, def] of Object.entries(MATH_FUNCTIONS)) {
    add(name, def.min === def.max ? `${name}(${def.min} argument${def.min === 1 ? '' : 's'})` : `${name}(${def.min} to ${def.max} arguments)`);
  }
  return out;
}

/** Built-in constants (pi, e, i). */
export function calculatorConstants(): string[] {
  return [...Object.keys(MATH_CONSTANTS), ...Object.keys(PHYSICAL_CONSTANTS)];
}

/** Unit names `calculate` understands ("5 km to mi"), with labels and categories (AC-191). */
export { calculatorUnits, physicalConstants } from './units';
