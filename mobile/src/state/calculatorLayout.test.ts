// Fix items 37, 44, 45: the phone calculator's graph, history and labels.
import { describe, expect, test } from 'vitest';
import { GRAPH_TOOLS } from './graphAnalyse.ts';
import { KEY_PAGES, NUMBER_MODES } from './calculatorTools.ts';
import { graphHeight, historyHeight, isCleanLabel } from './calculatorLayout.ts';

// Window heights in dp: 360x780 phone, 412x915 (A54-class), small 640.
const HEIGHTS = [640, 780, 915];

describe('graph height (item 37)', () => {
  test('about 45% of the screen, enlarged about 80%', () => {
    expect(graphHeight(780, false)).toBe(351);
    expect(graphHeight(915, false)).toBe(412);
    expect(graphHeight(780, true)).toBe(624);
  });
  test('never a strip: at least 240 dp, enlarged always bigger', () => {
    for (const h of [400, ...HEIGHTS]) {
      expect(graphHeight(h, false)).toBeGreaterThanOrEqual(240);
      expect(graphHeight(h, true)).toBeGreaterThan(graphHeight(h, false));
    }
  });
});

describe('Scientific history height (item 44)', () => {
  test('at least 180 dp (about 4 entries), at most 360', () => {
    for (const h of [400, ...HEIGHTS, 2000]) {
      const v = historyHeight(h);
      expect(v).toBeGreaterThanOrEqual(180);
      expect(v).toBeLessThanOrEqual(360);
    }
    expect(historyHeight(780)).toBe(234);
  });
});

describe('labels (item 45)', () => {
  test('calculator labels have no edge spaces or line breaks', () => {
    const labels = [...KEY_PAGES.map((p) => p.label), ...NUMBER_MODES.map((m) => m.label), ...GRAPH_TOOLS.map((g) => g.label), 'Decimal', 'Exact', 'Reset', 'Trace'];
    for (const l of labels) expect(isCleanLabel(l), JSON.stringify(l)).toBe(true);
    expect(isCleanLabel('Reset ')).toBe(false);
    expect(isCleanLabel('Reset ')).toBe(false);
  });
});
