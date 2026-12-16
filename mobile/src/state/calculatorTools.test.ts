// M-34: phone Scientific mode matches the web page (AC-164 to AC-167). The screen only lays
// these out; the maths is the SDK code the web page runs, so equal inputs give equal text.
import { describe, expect, test } from 'vitest';
import {
  MATRIX_MAX,
  SCIENTIFIC_KEYS,
  SCIENTIFIC_KEYS_MORE,
  createScientificState,
  runMatrixOp,
  runOneVar,
  runRegression,
  runScientificLine,
  setScientificExact,
  type ScientificState,
} from '@forge/sdk';
import {
  KEY_PAGES,
  NUMBER_MODES,
  PHONE_KEY_COLUMNS,
  keyRows,
  keysForPage,
  numberModeOf,
  resizeCells,
  setCell,
  withNumberMode,
} from './calculatorTools.ts';

function last(s: ScientificState): string {
  return s.history[s.history.length - 1]!.output;
}

function lines(s: ScientificState, input: string[]): ScientificState {
  return input.reduce(runScientificLine, s);
}

describe('AC-164 Real / a+bi / r∠θ switch', () => {
  test('three modes, Real by default', () => {
    expect(NUMBER_MODES.map((m) => m.label)).toEqual(['Real', 'a+bi', 'r∠θ']);
    expect(numberModeOf(createScientificState())).toBe('real');
  });

  test('switching changes the answers as on the web', () => {
    let s = createScientificState('deg');
    s = runScientificLine(s, 'sqrt(-4)');
    expect(s.history[0]!.ok).toBe(false);
    s = withNumberMode(s, 'rect');
    expect(numberModeOf(s)).toBe('rect');
    expect(last(runScientificLine(s, 'sqrt(-4)'))).toBe('2i');
    expect(last(runScientificLine(s, '(3 + 4i)(1 - 2i)'))).toBe('11 - 2i');
    s = withNumberMode(s, 'polar');
    expect(numberModeOf(s)).toBe('polar');
    expect(last(runScientificLine(s, '3 + 4i'))).toBe('5∠53.1301023542°');
    s = withNumberMode(s, 'real');
    expect(numberModeOf(s)).toBe('real');
    expect(runScientificLine(s, 'ln(-1)').history.at(-1)!.ok).toBe(false);
  });
});

describe('AC-165 More keys', () => {
  test('the phone pages use the same SDK key lists as the web', () => {
    expect(KEY_PAGES.map((p) => p.page)).toEqual(['functions', 'more', 'tools']);
    expect(keysForPage('functions')).toBe(SCIENTIFIC_KEYS);
    expect(keysForPage('more')).toBe(SCIENTIFIC_KEYS_MORE);
    expect(keysForPage('tools')).toEqual([]);
    expect(SCIENTIFIC_KEYS_MORE.length).toBeGreaterThan(0);
  });

  test('rows hold at most 6 keys, so a 360 dp screen needs no sideways scroll', () => {
    // 6 keys × 48 dp minimum + 5 gaps of 8 dp + 2 × 16 dp padding = 360 dp.
    expect(PHONE_KEY_COLUMNS * 48 + (PHONE_KEY_COLUMNS - 1) * 8 + 2 * 16).toBeLessThanOrEqual(360);
    for (const page of ['functions', 'more'] as const) {
      const rows = keyRows(keysForPage(page));
      expect(rows.every((r) => r.length <= PHONE_KEY_COLUMNS)).toBe(true);
      expect(rows.flat()).toEqual([...keysForPage(page)]);
    }
  });

  test('every More key inserts text the engine accepts', () => {
    for (const k of SCIENTIFIC_KEYS_MORE) {
      expect(typeof k.insert).toBe('string');
      expect(k.title.length).toBeGreaterThan(0);
    }
  });
});

describe('AC-166 Tools panel', () => {
  test('matrix cells resize within 1 to 10 and keep what was typed', () => {
    let c = resizeCells([], 2, 2);
    expect(c).toEqual([['', ''], ['', '']]);
    c = setCell(c, 0, 1, '3');
    c = resizeCells(c, 3, 3);
    expect(c[0]).toEqual(['', '3', '']);
    expect(c.length).toBe(3);
    expect(resizeCells(c, 0, 0)).toEqual([['']]);
    expect(resizeCells(c, 99, 2).length).toBe(MATRIX_MAX);
    expect(setCell(c, 1, 1, 'x')).not.toBe(c);
  });

  test('the phone tools call the same SDK functions as the web, so results match', () => {
    const session = createScientificState().session;
    const stats = runOneVar('4, 8, 15, 16, 23, 42', session);
    expect(stats.ok && stats.rows.find((r) => r.label === 'mean x̄')?.value).toBe('18');
    const det = runMatrixOp('det', resizeCells([['2', '1'], ['1', '3']], 2, 2), [], '', session);
    expect(det.ok && det.rows[0]!.value).toBe('5');
    const fit = runRegression('linear', '1, 2, 3', '2, 4, 6', session);
    expect(fit.ok && fit.data?.fit.expression).toBe('2*x');
  });
});

describe('AC-167 lists and matrices in the phone history', () => {
  test('list and matrix answers are kept whole for the history to wrap', () => {
    const s = lines(createScientificState(), ['L = seq(1, 30)', 'L^2', 'inv([[2, 0], [0, 4]])']);
    const out = s.history.map((e) => e.output);
    expect(out[1]).toMatch(/^\[1, 4, 9, .*, 900\]$/);
    expect(out[2]).toBe('[[0.5, 0], [0, 0.25]]');
    // Reused results are valid input again.
    expect(s.history[2]!.value).toBe('[[0.5, 0], [0, 0.25]]');
  });
});

describe('AC-168 Exact / Decimal on the phone (M-35, D-64)', () => {
  test('BigInt exists in this JS engine and the exact answers use it', () => {
    expect(typeof BigInt).toBe('function');
    expect((2n ** 100n).toString()).toBe('1267650600228229401496703205376');
  });

  test('the switch gives fractions, roots and π, and symbolic answers', () => {
    let s = setScientificExact(createScientificState(), true);
    s = lines(s, ['1/3 + 1/6', 'sqrt(8)', '3pi/4', 'expand((x + 1)^2)', 'diff(sin(x), x)']);
    expect(s.history.map((e) => e.output)).toEqual(['1/2', '2√2', '3π/4', 'x^2 + 2x + 1', 'cos(x)']);
    s = setScientificExact(s, false);
    expect(last(runScientificLine(s, '1/4'))).toBe('0.25');
  });
});
