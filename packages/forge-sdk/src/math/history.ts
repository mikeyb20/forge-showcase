// packages/forge-sdk/src/math/history.ts
// Scientific-mode state shared by web and phone (AC-90, AC-92): the math session, the history
// list (last 200 lines), the function keys, and a JSON form for localStorage / AsyncStorage.
// Platforms only render this and store the string.

import { DIM_NAMES, unitQuantity } from './units';
import { mathErrorLabel, type MathErrorKind } from './errors';
import { createMathSession, evaluateLine, formatFor, type ComplexForm, type MathSession, type MathUserFunction } from './evaluate';
import { hasOwn, type AngleMode } from './functions';
import { parseStatement } from './parser';
import { isComplex, type MathValue } from './values';

export const CALC_HISTORY_LIMIT = 200;
/** Storage key for the scientific state (web localStorage and phone AsyncStorage). */
export const CALC_STORAGE_KEY = 'forge_calculator_v1';
/** Storage key for the chosen mode. */
export const CALC_MODE_KEY = 'forge_calculator_mode';

export type CalculatorMode = 'basic' | 'scientific' | 'graph';

export function parseCalculatorMode(raw: string | null | undefined): CalculatorMode {
  return raw === 'scientific' || raw === 'graph' ? raw : 'basic';
}

export interface CalcHistoryEntry {
  id: number;
  input: string;
  ok: boolean;
  /** Result text ("42", "a = 5", "f(x) = x^2") or the error line ("Domain error: …"). */
  output: string;
  /** The bare result, re-usable as input; absent for errors and definitions. */
  value?: string;
  errorKind?: MathErrorKind;
}

export interface ScientificState {
  session: MathSession;
  history: CalcHistoryEntry[];
  nextId: number;
}

export function createScientificState(angle: AngleMode = 'rad'): ScientificState {
  return { session: createMathSession(angle), history: [], nextId: 1 };
}

function entryFor(id: number, input: string, r: ReturnType<typeof evaluateLine>['result']): CalcHistoryEntry {
  if (!r.ok) {
    return {
      id,
      input,
      ok: false,
      output: `${mathErrorLabel(r.error.kind)}: ${r.error.message}`,
      errorKind: r.error.kind,
    };
  }
  const o = r.value;
  if (o.kind === 'define') return { id, input, ok: true, output: o.text };
  // A complex result goes back in brackets, so 2 × (3 - 4i) multiplies the whole number.
  const reuse = isComplex(o.value) ? `(${o.text})` : o.text;
  const shown = o.approximate ? `≈ ${o.text}` : o.text; // a numeric limit estimate (AC-176)
  if (o.kind === 'assign') return { id, input, ok: true, output: `${o.name} = ${shown}`, value: reuse };
  return { id, input, ok: true, output: shown, value: reuse };
}

/** Evaluate a typed line and add it to the history. A blank line changes nothing. */
export function runScientificLine(state: ScientificState, input: string): ScientificState {
  const line = input.trim();
  if (line === '') return state;
  const { result, session } = evaluateLine(state.session, line);
  const history = [...state.history, entryFor(state.nextId, line, result)];
  return {
    session,
    history: history.length > CALC_HISTORY_LIMIT ? history.slice(-CALC_HISTORY_LIMIT) : history,
    nextId: state.nextId + 1,
  };
}

export function setScientificAngle(state: ScientificState, angle: AngleMode): ScientificState {
  return { ...state, session: { ...state.session, angle } };
}

/** Empty the history; variables, functions and ans stay. */
export function clearScientificHistory(state: ScientificState): ScientificState {
  return { ...state, history: [] };
}

/**
 * Real or complex mode (AC-105), and how complex answers are shown. In real mode sqrt(-1) is a
 * Domain error; complex numbers typed with i still work either way.
 */
export function setScientificComplex(state: ScientificState, complex: boolean, form: ComplexForm = 'rect'): ScientificState {
  return { ...state, session: { ...state.session, complex, complexForm: form } };
}

/** Exact answers (1/3, 2√2, 3π/4) or decimals (M-35, AC-168). */
export function setScientificExact(state: ScientificState, exact: boolean): ScientificState {
  const session = { ...state.session };
  if (exact) session.exact = true;
  else delete session.exact;
  return { ...state, session };
}

/** Forget variables, functions and ans; the history, angle and complex settings stay. */
export function clearScientificMemory(state: ScientificState): ScientificState {
  const s = state.session;
  return { ...state, session: { ...createMathSession(s.angle), ...complexSettings(s) } };
}

function complexSettings(s: MathSession): Pick<MathSession, 'complex' | 'complexForm' | 'exact'> {
  const out: Pick<MathSession, 'complex' | 'complexForm' | 'exact'> = {};
  if (s.exact) out.exact = true;
  if (s.complex) out.complex = true;
  if (s.complexForm === 'polar') out.complexForm = 'polar';
  return out;
}

export interface CalcVariableRow {
  name: string;
  /** "a = 5" or "f(x) = x^2 + 1". */
  text: string;
  /** What a tap inserts: "a" or "f(". */
  insert: string;
}

/** Variables then user functions, each sorted by name, plus ans when set. */
export function scientificVariables(session: MathSession): CalcVariableRow[] {
  const rows: CalcVariableRow[] = [];
  if (session.ans !== undefined) rows.push({ name: 'ans', text: `ans = ${formatFor(session, session.ans)}`, insert: 'ans' });
  for (const name of Object.keys(session.vars).sort()) {
    rows.push({ name, text: `${name} = ${formatFor(session, session.vars[name]!)}`, insert: name });
  }
  for (const name of Object.keys(session.fns).sort()) {
    rows.push({ name, text: session.fns[name]!.text, insert: `${name}(` });
  }
  return rows;
}

// --- function keys ---

export interface ScientificKey {
  label: string;
  /** Text put in at the cursor. */
  insert: string;
  /** Spoken / hover name. */
  title: string;
}

const fnKey = (name: string, title: string): ScientificKey => ({ label: name, insert: `${name}(`, title });

/** Function keys for scientific mode, in display order (rows of 6 fit both screens). */
export const SCIENTIFIC_KEYS: readonly ScientificKey[] = [
  fnKey('sin', 'sine'),
  fnKey('cos', 'cosine'),
  fnKey('tan', 'tangent'),
  fnKey('ln', 'natural log'),
  fnKey('log', 'log base 10'),
  { label: 'eˣ', insert: 'exp(', title: 'e to the power' },
  { label: 'sin⁻¹', insert: 'asin(', title: 'inverse sine' },
  { label: 'cos⁻¹', insert: 'acos(', title: 'inverse cosine' },
  { label: 'tan⁻¹', insert: 'atan(', title: 'inverse tangent' },
  { label: '√', insert: 'sqrt(', title: 'square root' },
  { label: 'ⁿ√', insert: 'root(', title: 'nth root: root(x, n)' },
  { label: '10ˣ', insert: '10^', title: 'ten to the power' },
  fnKey('sinh', 'hyperbolic sine'),
  fnKey('cosh', 'hyperbolic cosine'),
  fnKey('tanh', 'hyperbolic tangent'),
  { label: 'x²', insert: '^2', title: 'square' },
  { label: 'xʸ', insert: '^', title: 'power' },
  { label: 'x!', insert: '!', title: 'factorial' },
  fnKey('abs', 'absolute value'),
  fnKey('round', 'round'),
  fnKey('floor', 'floor'),
  { label: 'π', insert: 'pi', title: 'pi' },
  { label: 'e', insert: 'e', title: 'e' },
  { label: 'ans', insert: 'ans', title: 'last answer' },
  { label: '(', insert: '(', title: 'open bracket' },
  { label: ')', insert: ')', title: 'close bracket' },
  { label: ',', insert: ', ', title: 'comma' },
  { label: '=', insert: ' = ', title: 'assign: a = 5 or f(x) = …' },
  { label: 'x', insert: 'x', title: 'variable x' },
  { label: '%', insert: '%', title: 'percent' },
];

/**
 * The second key page (M-30): complex numbers, number tools and probability. Same layout rules
 * as SCIENTIFIC_KEYS; each function key inserts "name(".
 */
export const SCIENTIFIC_KEYS_MORE: readonly ScientificKey[] = [
  { label: 'i', insert: 'i', title: 'imaginary unit' },
  { label: '∠', insert: '∠', title: 'polar form: r∠θ' },
  { label: '°', insert: '°', title: 'degrees' },
  fnKey('re', 'real part'),
  fnKey('im', 'imaginary part'),
  fnKey('conj', 'complex conjugate'),
  fnKey('arg', 'argument (angle)'),
  fnKey('polar', 'polar(r, θ)'),
  fnKey('gcd', 'greatest common divisor'),
  fnKey('lcm', 'least common multiple'),
  fnKey('mod', 'mod(a, b)'),
  { label: 'nCr', insert: 'nCr(', title: 'combinations: nCr(n, r)' },
  { label: 'nPr', insert: 'nPr(', title: 'permutations: nPr(n, r)' },
  { label: 'rand', insert: 'rand()', title: 'random number from 0 to 1' },
  fnKey('randInt', 'random whole number: randInt(a, b)'),
  { label: '0x', insert: '0x', title: 'hexadecimal number' },
  { label: '0b', insert: '0b', title: 'binary number' },
  { label: '0o', insert: '0o', title: 'octal number' },
  fnKey('normpdf', 'normal pdf: normpdf(x, μ, σ)'),
  fnKey('normcdf', 'normal cdf: normcdf(x, μ, σ) = P(X ≤ x)'),
  fnKey('invnorm', 'inverse normal: invnorm(p, μ, σ)'),
  fnKey('binompdf', 'binomial pdf: binompdf(n, p, k)'),
  fnKey('binomcdf', 'binomial cdf: binomcdf(n, p, k)'),
  fnKey('poissonpdf', 'Poisson pdf: poissonpdf(λ, k)'),
  fnKey('poissoncdf', 'Poisson cdf: poissoncdf(λ, k)'),
  fnKey('erf', 'error function'),
  fnKey('ceil', 'ceiling'),
  fnKey('sign', 'sign'),
  { label: '(', insert: '(', title: 'open bracket' },
  { label: ')', insert: ')', title: 'close bracket' },
];

/** Put `insert` in place of the selection; returns the new text and cursor. */
export function insertAtCursor(
  text: string,
  selStart: number,
  selEnd: number,
  insert: string,
): { text: string; cursor: number } {
  const a = Math.max(0, Math.min(selStart, text.length));
  const b = Math.max(a, Math.min(selEnd, text.length));
  return { text: text.slice(0, a) + insert + text.slice(b), cursor: a + insert.length };
}

// --- storage ---

interface StoredState {
  v: 1;
  angle: AngleMode;
  complex?: boolean;
  complexForm?: ComplexForm;
  exact?: boolean;
  vars: Record<string, MathValue>;
  fns: string[];
  ans?: MathValue;
  history: CalcHistoryEntry[];
  nextId: number;
}

export function serializeScientific(state: ScientificState): string {
  const s = state.session;
  const stored: StoredState = {
    v: 1,
    angle: s.angle,
    ...complexSettings(s),
    vars: { ...s.vars },
    fns: Object.values(s.fns).map((f) => f.text),
    history: state.history,
    nextId: state.nextId,
  };
  if (s.ans !== undefined) stored.ans = s.ans;
  return JSON.stringify(stored);
}

function isScalarValue(v: unknown): boolean {
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v !== 'object' || v === null) return false;
  const c = v as { kind?: unknown; re?: unknown; im?: unknown };
  return c.kind === 'complex' && typeof c.re === 'number' && typeof c.im === 'number' &&
    Number.isFinite(c.re) && Number.isFinite(c.im);
}

// Stored values: numbers, complex numbers, lists and real matrices (M-33).
function isValue(v: unknown): v is MathValue {
  if (isScalarValue(v)) return true;
  if (typeof v !== 'object' || v === null) return false;
  const c = v as { kind?: unknown; items?: unknown; rows?: unknown; text?: unknown };
  if (c.kind === 'expr') return typeof c.text === 'string' && c.text.length > 0 && c.text.length <= 4000;
  if (c.kind === 'quantity') return isStoredQuantity(v);
  if (c.kind === 'list') return Array.isArray(c.items) && c.items.every(isScalarValue);
  if (c.kind !== 'matrix' || !Array.isArray(c.rows) || c.rows.length === 0) return false;
  const rows = c.rows as unknown[];
  const width = Array.isArray(rows[0]) ? rows[0].length : 0;
  return width > 0 && rows.every((r) => Array.isArray(r) && r.length === width &&
    r.every((x) => typeof x === 'number' && Number.isFinite(x)));
}

// A stored quantity must name known units whose dimension matches (M-38).
function isStoredQuantity(v: unknown): boolean {
  const c = v as { si?: unknown; dim?: unknown; unit?: unknown; affine?: unknown; bare?: unknown };
  if (typeof c.si !== 'number' || !Number.isFinite(c.si) || !Array.isArray(c.unit) || c.unit.length > 12) return false;
  if (c.bare !== undefined) return false;
  if (c.affine !== undefined && c.affine !== 'degC' && c.affine !== 'degF') return false;
  const ok = c.unit.every((t: unknown) => {
    const u = t as { sym?: unknown; pow?: unknown };
    return typeof u.sym === 'string' && typeof u.pow === 'number' && Number.isFinite(u.pow) && unitQuantity(u.sym) !== undefined && !u.sym.startsWith('_');
  });
  return ok && Array.isArray(c.dim) && c.dim.length === DIM_NAMES.length && c.dim.every((x) => typeof x === 'number' && Number.isFinite(x));
}

function isEntry(e: unknown): e is CalcHistoryEntry {
  if (typeof e !== 'object' || e === null) return false;
  const x = e as Record<string, unknown>;
  return typeof x['id'] === 'number' && typeof x['input'] === 'string' && typeof x['ok'] === 'boolean' &&
    typeof x['output'] === 'string' && (x['value'] === undefined || typeof x['value'] === 'string');
}

// Re-parse a stored definition rather than trusting a stored tree.
function restoreFunction(text: unknown): [string, MathUserFunction] | null {
  if (typeof text !== 'string') return null;
  try {
    const stmt = parseStatement(text);
    if (stmt.type !== 'define') return null;
    return [stmt.name, { params: stmt.params, body: stmt.body, text }];
  } catch {
    return null;
  }
}

/** Read stored state; anything missing or malformed falls back to a fresh state. */
export function parseScientific(raw: string | null | undefined): ScientificState {
  if (!raw) return createScientificState();
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return createScientificState();
  }
  if (typeof data !== 'object' || data === null || (data as { v?: unknown }).v !== 1) {
    return createScientificState();
  }
  const d = data as Partial<Record<keyof StoredState, unknown>>;
  const angle: AngleMode = d.angle === 'deg' ? 'deg' : 'rad';
  const vars: Record<string, MathValue> = {};
  if (typeof d.vars === 'object' && d.vars !== null) {
    for (const [k, v] of Object.entries(d.vars)) if (isValue(v)) vars[k] = v;
  }
  const fns: Record<string, MathUserFunction> = {};
  if (Array.isArray(d.fns)) {
    for (const t of d.fns) {
      const f = restoreFunction(t);
      if (f && !hasOwn(vars, f[0])) fns[f[0]] = f[1];
    }
  }
  const history = Array.isArray(d.history) ? d.history.filter(isEntry).slice(-CALC_HISTORY_LIMIT) : [];
  const maxId = history.reduce((m, e) => Math.max(m, e.id), 0);
  const nextId = typeof d.nextId === 'number' && d.nextId > maxId ? d.nextId : maxId + 1;
  const session: MathSession = { angle, vars, fns };
  if (d.complex === true) session.complex = true;
  if (d.complexForm === 'polar') session.complexForm = 'polar';
  if (d.exact === true) session.exact = true;
  if (isValue(d.ans)) session.ans = d.ans;
  return { session, history, nextId };
}
