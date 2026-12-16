import { describe, expect, test } from 'vitest';
import { compileGraph, createGraphState } from '@forge/sdk';
import { analyseGraph } from './graphAnalyse.ts';

function curves(...texts: string[]) {
  const g = createGraphState();
  texts.forEach((t, i) => (g.entries[i] = { text: t, textY: '', visible: true }));
  return { g, c: compileGraph(g) };
}

describe('analyseGraph (M-31: zeros, min, max, intersect on the phone)', () => {
  test('zeros of x^3 - 2x', () => {
    const { g, c } = curves('x^3 - 2x');
    const r = analyseGraph('zero', c[0], undefined, g.window);
    expect(r.markers.map((m) => Math.round(m.x * 1e6) / 1e6)).toEqual([-1.414214, 0, 1.414214]);
    expect(r.lines[0]).toMatch(/^y1 zero: x = -1\.4142136/);
  });

  test('min and max', () => {
    const { g, c } = curves('x^3 - 2x');
    const max = analyseGraph('max', c[0], undefined, g.window);
    expect(max.markers.map((m) => Math.round(m.x * 1e5) / 1e5)).toContain(-0.8165);
    const min = analyseGraph('min', c[0], undefined, g.window);
    expect(min.markers.map((m) => Math.round(m.x * 1e5) / 1e5)).toContain(0.8165);
  });

  test('intersect needs two curves', () => {
    const { g, c } = curves('x^2', 'x + 2');
    const r = analyseGraph('intersect', c[0], c[1], g.window);
    expect(r.markers.map((m) => Math.round(m.x * 1e9) / 1e9)).toEqual([-1, 2]);
    expect(analyseGraph('intersect', c[0], c[0], g.window).lines).toEqual(['Pick two different curves']);
    expect(analyseGraph('zero', undefined, undefined, g.window).lines).toEqual(['Enter a function first']);
    expect(analyseGraph('zero', curves('x^2 + 1').c[0], undefined, g.window).lines).toEqual(['No zero in view']);
  });
});
