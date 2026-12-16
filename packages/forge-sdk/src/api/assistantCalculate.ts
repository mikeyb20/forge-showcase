// The Assistant's calculate reply on this device (AC-215, AC-216), split out of
// assistantActions.ts so reading a reply never loads the math engine (fix list 51).
import { calculate, type CalculateErrorKind, type CalculateResult } from '../math/calculate.ts';
import { mathErrorLabel } from '../math/errors.ts';
import type { AngleMode } from '../math/functions.ts';
import { parseScientific, runScientificLine, serializeScientific, setScientificAngle } from '../math/history.ts';

/**
 * A calculate reply worked out on this device (AC-215, AC-216) with the math engine's one
 * stable entry point, calculate() (AC-162): complex mode on, so sqrt(-1) is i; lines may be
 * joined with ";". The engine decides which names exist; there is no list of its own here.
 * Never throws: { ok, text } or { ok: false, error: { kind, message } }.
 */
export function assistantCalculate(expression: string, angle: AngleMode = 'rad'): CalculateResult {
  return calculate(expression, { angle, complex: true });
}

/** "= 12", or "≈ 2.718" when the engine only estimated the answer (a numeric limit). */
export function assistantCalculationLine(result: { text: string; approximate?: true }): string {
  return `${result.approximate ? '≈' : '='} ${result.text}`;
}

/** "Divide by zero: …" for a failed calculation: the error's kind, then its message. */
export function assistantCalculationError(error: { kind: CalculateErrorKind; message: string }): string {
  const label = error.kind === 'Internal' ? 'Internal error' : mathErrorLabel(error.kind);
  return error.message ? `${label}: ${error.message}` : label;
}

/**
 * The stored scientific calculator (CALC_STORAGE_KEY) with the expression run as its newest
 * history line, in the reply's angle mode, keeping the user's own angle setting. The
 * Calculator opens with it in its history, ready to re-use or edit ("Open in Calculator").
 */
export function calculatorStateWithExpression(
  raw: string | null | undefined,
  expression: string,
  angle: AngleMode = 'rad',
): string {
  const state = parseScientific(raw);
  const own = state.session.angle;
  const ran = runScientificLine(setScientificAngle(state, angle), expression);
  return serializeScientific(setScientificAngle(ran, own));
}
