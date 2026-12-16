// The light half of the Assistant's calculator handoff (fix list 6): the handoff's shape, its
// URL and the tidy-up of loose reply data. It imports nothing from the math engine, so the
// Assistant can read a calculator_open reply without loading the engine (fix list 51).
// The checks that need the engine live in handoff.ts, which re-exports all of this.

import { GRAPH_MAX_CURVES } from './limits';

/** Most lines one handoff carries (the skill's maxItems). */
export const CALC_HANDOFF_MAX_LINES = GRAPH_MAX_CURVES;
/** Longest line (the skill's maxLength). */
export const CALC_HANDOFF_MAX_CHARS = 200;

export type CalculatorHandoffMode = 'scientific' | 'graph';

export interface CalculatorHandoff {
  mode: CalculatorHandoffMode;
  expressions: string[];
}

/** One handed-over line after the check: `error` says why it was left out. */
export interface CalculatorHandoffLine {
  expression: string;
  ok: boolean;
  error?: string;
}

function cleanLines(lines: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const l of lines) {
    if (typeof l !== 'string') continue;
    const t = l.trim();
    if (t === '' || t.length > CALC_HANDOFF_MAX_CHARS) continue;
    out.push(t);
    if (out.length >= CALC_HANDOFF_MAX_LINES) break;
  }
  return out;
}

/** A handoff from loose data (a reply's `data`), or null when nothing usable is in it. */
export function toCalculatorHandoff(mode: unknown, expressions: unknown): CalculatorHandoff | null {
  if (mode !== 'scientific' && mode !== 'graph') return null;
  const lines = Array.isArray(expressions) ? cleanLines(expressions) : [];
  return lines.length > 0 ? { mode, expressions: lines } : null;
}

/** `/calculator?mode=graph&expr=…`: the Calculator applies it on load. */
export function calculatorHandoffRoute(h: CalculatorHandoff): string {
  const q = new URLSearchParams({ mode: h.mode });
  for (const e of h.expressions) q.append('expr', e);
  return `/calculator?${q.toString()}`;
}

/** The handoff in a Calculator URL's query string (`?mode=…&expr=…`), or null. */
export function parseCalculatorHandoff(search: string): CalculatorHandoff | null {
  const q = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  if (!q.has('expr')) return null;
  return toCalculatorHandoff(q.get('mode'), q.getAll('expr'));
}
