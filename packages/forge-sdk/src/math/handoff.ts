// The Assistant's calculator handoff (fix list 6, calculator_open): lines to fill in the
// Calculator, in scientific or graph mode. The handoff travels in the URL
// (`/calculator?mode=graph&expr=…&expr=…`), so it works from any page, including the
// Calculator itself, and a stored reply's button can open it again. Every line is checked
// with this engine's own parser before it goes in; the ones that fail are reported, not added.

import { createMathSession, type MathSession } from './evaluate';
import { MathError, mathErrorLabel } from './errors';
import {
  compileGraph,
  createGraphState,
  GRAPH_MAX_CURVES,
  syncSliders,
  type GraphEntry,
  type GraphState,
} from './graphState';
import { runScientificLine, type ScientificState } from './history';
import { parseStatement } from './parser';

export {
  CALC_HANDOFF_MAX_CHARS,
  CALC_HANDOFF_MAX_LINES,
  calculatorHandoffRoute,
  parseCalculatorHandoff,
  toCalculatorHandoff,
  type CalculatorHandoff,
  type CalculatorHandoffLine,
  type CalculatorHandoffMode,
} from './handoffRoute';
import type { CalculatorHandoff, CalculatorHandoffLine } from './handoffRoute';

function errorText(e: { kind: string; message: string }): string {
  const label = mathErrorLabel(e.kind as Parameters<typeof mathErrorLabel>[0]);
  return e.message ? `${label}: ${e.message}` : label;
}

/**
 * Check each line as the target mode will read it. Scientific: every `;`-joined statement
 * must parse. Graph: the line must compile as a function-mode entry, with any free names
 * (a, b, …) given sliders as the graph does.
 */
export function checkCalculatorHandoff(
  h: CalculatorHandoff,
  session: MathSession = createMathSession(),
): CalculatorHandoffLine[] {
  if (h.mode === 'scientific') {
    return h.expressions.map((expression) => {
      try {
        const parts = expression.split(';').map((p) => p.trim()).filter((p) => p !== '');
        if (parts.length === 0) throw new MathError('Syntax', 'Nothing to calculate');
        for (const p of parts) parseStatement(p);
        return { expression, ok: true };
      } catch (e) {
        if (e instanceof MathError) return { expression, ok: false, error: errorText(e) };
        return { expression, ok: false, error: 'Could not read it' };
      }
    });
  }
  // One throwaway graph holding just these lines, so each is checked the way it will be drawn.
  let state: GraphState = { ...createGraphState(), kind: 'function' };
  state.entries = state.entries.map((e, i) => ({ ...e, text: h.expressions[i] ?? '' }));
  state = syncSliders(state, session);
  const compiled = compileGraph(state, session);
  return h.expressions.map((expression, index) => {
    const c = compiled.find((x) => x.index === index);
    return c?.error ? { expression, ok: false, error: errorText(c.error) } : { expression, ok: true };
  });
}

/** The lines that passed the check. */
export function handoffLinesOk(lines: readonly CalculatorHandoffLine[]): string[] {
  return lines.filter((l) => l.ok).map((l) => l.expression);
}

/**
 * The graph with the handed-over lines on top, in function mode: the user's own non-blank
 * entries follow and the ones that no longer fit (GRAPH_MAX_CURVES) drop off the end.
 * Sliders are made for any new free names.
 */
export function applyGraphHandoff(
  state: GraphState,
  lines: readonly string[],
  session: MathSession = createMathSession(),
): GraphState {
  if (lines.length === 0) return state;
  const keep = state.kind === 'function' ? state.entries.filter((e) => e.text.trim() !== '') : [];
  const fresh: GraphEntry[] = lines.map((text) => ({ text, textY: '', visible: true }));
  const blank = createGraphState().entries;
  const entries = [...fresh, ...keep, ...blank].slice(0, GRAPH_MAX_CURVES);
  return syncSliders({ ...state, kind: 'function', entries }, session);
}

/** The scientific calculator with each line run, in order, as its newest history. */
export function applyScientificHandoff(state: ScientificState, lines: readonly string[]): ScientificState {
  return lines.reduce((s, line) => runScientificLine(s, line), state);
}
