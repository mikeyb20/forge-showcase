import { describe, expect, test } from 'vitest';
import {
  CALC_HANDOFF_MAX_LINES,
  applyGraphHandoff,
  applyScientificHandoff,
  calculatorHandoffRoute,
  checkCalculatorHandoff,
  handoffLinesOk,
  parseCalculatorHandoff,
  toCalculatorHandoff,
} from './handoff';
import { createGraphState, GRAPH_MAX_CURVES } from './graphState';
import { createScientificState } from './history';

describe('Fix 4: calculator handoff', () => {
  test('the route round-trips through the URL', () => {
    const h = { mode: 'graph' as const, expressions: ['y = x^2', 'sin(x) & 1', 'a*x + b'] };
    const route = calculatorHandoffRoute(h);
    expect(route.startsWith('/calculator?mode=graph&expr=')).toBe(true);
    expect(parseCalculatorHandoff(route.slice('/calculator'.length))).toEqual(h);
    expect(parseCalculatorHandoff('?mode=graph')).toBeNull();
    expect(parseCalculatorHandoff('?mode=basic&expr=1')).toBeNull();
    expect(parseCalculatorHandoff('')).toBeNull();
  });

  test('at most 6 lines of at most 200 characters; blanks dropped', () => {
    const many = Array.from({ length: 9 }, (_, i) => `x+${i}`);
    expect(toCalculatorHandoff('scientific', many)?.expressions).toHaveLength(CALC_HANDOFF_MAX_LINES);
    expect(toCalculatorHandoff('graph', ['  ', 'x'.repeat(201), 'x'])?.expressions).toEqual(['x']);
    expect(toCalculatorHandoff('graph', 'x')).toBeNull();
  });

  test('scientific lines are parsed; failures say why', () => {
    const lines = checkCalculatorHandoff({ mode: 'scientific', expressions: ['x = 3; x^2', 'sin(', '60 mph to km/h', ';'] });
    expect(lines.map((l) => l.ok)).toEqual([true, false, true, false]);
    expect(lines[1]?.error).toMatch(/^Syntax/);
    expect(handoffLinesOk(lines)).toEqual(['x = 3; x^2', '60 mph to km/h']);
  });

  test('graph lines compile as the graph reads them, free names becoming sliders', () => {
    const lines = checkCalculatorHandoff({
      mode: 'graph',
      expressions: ['y = x^2', 'a*x^2 + b', 'x^2 + y^2 = 4', 'sin(', 'x)'],
    });
    expect(lines.map((l) => l.ok)).toEqual([true, true, true, false, false]);
    expect(lines[3]?.error).toMatch(/^Syntax/);
    expect(lines[4]?.error).toBeTruthy();
  });

  test('graph: new lines go on top, the user\'s own follow, sliders made', () => {
    const mine = createGraphState();
    mine.entries[0] = { text: 'cos(x)', textY: '', visible: true };
    mine.entries[3] = { text: 'x/2', textY: '', visible: false };
    const next = applyGraphHandoff(mine, ['y = x^2', 'a*x']);
    expect(next.kind).toBe('function');
    expect(next.entries).toHaveLength(GRAPH_MAX_CURVES);
    expect(next.entries.map((e) => e.text)).toEqual(['y = x^2', 'a*x', 'cos(x)', 'x/2', '', '']);
    expect(next.sliders?.map((s) => s.name)).toEqual(['a']);
    // Full graph: the user's last entries drop off.
    const full = applyGraphHandoff({ ...mine, entries: mine.entries.map((e, i) => ({ ...e, text: `x+${i}` })) },
      ['1', '2', '3', '4', '5']);
    expect(full.entries.map((e) => e.text)).toEqual(['1', '2', '3', '4', '5', 'x+0']);
    // A polar graph becomes a function graph with only the new lines.
    const polar = applyGraphHandoff({ ...mine, kind: 'polar' }, ['x']);
    expect(polar.entries.map((e) => e.text)).toEqual(['x', '', '', '', '', '']);
    expect(applyGraphHandoff(mine, [])).toBe(mine);
  });

  test('scientific: each line runs as the newest history entry', () => {
    const s = applyScientificHandoff(createScientificState(), ['2+2', 'x = 3', 'x^2']);
    expect(s.history.slice(-3).map((h) => [h.input, h.ok])).toEqual([['2+2', true], ['x = 3', true], ['x^2', true]]);
    expect(s.history.at(-1)?.output).toBe('9');
  });
});
