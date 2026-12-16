// Phone Scientific mode, parity with web (M-34): number mode switch, key pages and the
// Tools panel's matrix grid. Pure helpers so they are tested in node; all maths is in
// @forge/sdk (math/history.ts, math/tools.ts), the same code the web page uses.

import {
  MATRIX_MAX,
  SCIENTIFIC_KEYS,
  SCIENTIFIC_KEYS_MORE,
  setScientificComplex,
  type ComplexForm,
  type ScientificKey,
  type ScientificState,
} from '@forge/sdk';

export type NumberMode = 'real' | ComplexForm;

export const NUMBER_MODES: readonly { mode: NumberMode; label: string; title: string }[] = [
  { mode: 'real', label: 'Real', title: 'Real numbers: sqrt(-1) is an error' },
  { mode: 'rect', label: 'a+bi', title: 'Complex answers as a + bi' },
  { mode: 'polar', label: 'r∠θ', title: 'Complex answers in polar form' },
];

export function numberModeOf(s: ScientificState): NumberMode {
  return s.session.complex ? (s.session.complexForm ?? 'rect') : 'real';
}

export function withNumberMode(s: ScientificState, mode: NumberMode): ScientificState {
  return setScientificComplex(s, mode !== 'real', mode === 'polar' ? 'polar' : 'rect');
}

/** Below the input line: the function keys, the More keys, or the Tools panel. */
export type KeyPage = 'functions' | 'more' | 'tools';

export const KEY_PAGES: readonly { page: KeyPage; label: string }[] = [
  { page: 'functions', label: 'Functions' },
  { page: 'more', label: 'More' },
  { page: 'tools', label: 'Tools' },
];

export function keysForPage(page: KeyPage): readonly ScientificKey[] {
  return page === 'functions' ? SCIENTIFIC_KEYS : page === 'more' ? SCIENTIFIC_KEYS_MORE : [];
}

/** Key rows for a phone: 6 per row fits 360 dp wide without sideways scrolling. */
export const PHONE_KEY_COLUMNS = 6;

export function keyRows<T>(items: readonly T[], size = PHONE_KEY_COLUMNS): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < items.length; i += size) rows.push(items.slice(i, i + size));
  return rows;
}

// --- matrix cells for the Matrices tool ---

export type Cells = string[][];

export function clampSize(n: number): number {
  return Math.max(1, Math.min(MATRIX_MAX, Math.round(n)));
}

/** A rows × cols grid keeping what was typed where it still fits. */
export function resizeCells(cells: Cells, rows: number, cols: number): Cells {
  const r = clampSize(rows);
  const c = clampSize(cols);
  return Array.from({ length: r }, (_, i) => Array.from({ length: c }, (_, j) => cells[i]?.[j] ?? ''));
}

export function setCell(cells: Cells, i: number, j: number, value: string): Cells {
  return cells.map((row, a) => (a === i ? row.map((v, b) => (b === j ? value : v)) : row));
}
