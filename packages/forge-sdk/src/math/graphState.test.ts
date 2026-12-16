import { describe, expect, it } from 'vitest';
import { createMathSession, evaluateLine } from './evaluate';
import {
  GRAPH_MAX_CURVES,
  compileGraph,
  createGraphState,
  defaultParamRange,
  graphEntryLabel,
  parseGraph,
  sampleCurve,
  serializeGraph,
  type GraphState,
} from './graphState';
import { parseCalculatorMode } from './history';

function withEntries(texts: string[], patch: Partial<GraphState> = {}): GraphState {
  const s = createGraphState();
  texts.forEach((t, k) => {
    s.entries[k] = { ...s.entries[k]!, text: t };
  });
  return { ...s, ...patch };
}

describe('graph state', () => {
  it('starts with 6 empty curves and the standard window', () => {
    const s = createGraphState();
    expect(s.entries).toHaveLength(GRAPH_MAX_CURVES);
    expect(s.window).toEqual({ xMin: -10, xMax: 10, yMin: -10, yMax: 10 });
    expect(compileGraph(s)).toEqual([]);
  });

  it('compiles entries against the scientific session; errors stay per curve', () => {
    let session = createMathSession();
    session = evaluateLine(session, 'f(x) = x^2 - 1').session;
    session = evaluateLine(session, 'k = 3').session;
    const curves = compileGraph(withEntries(['f(x)', '', 'k sin(x)', 'x +']), session);
    expect(curves.map((c) => c.index)).toEqual([0, 2, 3]);
    expect(curves[0]!.f!(2)).toBe(3);
    expect(curves[1]!.f!(Math.PI / 2)).toBe(3);
    expect(curves[2]!.error?.kind).toBe('Syntax');
  });

  it('polar accepts θ or theta; parametric needs both parts', () => {
    const polar = compileGraph(withEntries(['cos(3theta)', '2θ'], { kind: 'polar' }));
    expect(polar.map((c) => c.f!(0))).toEqual([1, 0]);
    const p = createGraphState();
    p.kind = 'parametric';
    p.entries[0] = { text: 'cos(t)', textY: 'sin(t)', visible: true };
    p.entries[1] = { text: 't', textY: 'y +', visible: true };
    const curves = compileGraph(p);
    expect(curves[0]!.g!(0)).toBe(0);
    expect(curves[1]!.error).not.toBeNull();
    expect(sampleCurve(p, curves[0]!, 100)[0]!.length).toBe(400);
  });

  it('labels per kind', () => {
    expect(graphEntryLabel('function', 0)).toBe('y1 =');
    expect(graphEntryLabel('polar', 2)).toBe('r3 =');
    expect(graphEntryLabel('parametric', 1, 'y')).toBe('y2(t) =');
  });

  it('parameter range follows the angle mode', () => {
    expect(defaultParamRange(createMathSession('deg'))).toEqual({ tMin: 0, tMax: 360 });
    expect(defaultParamRange(createMathSession()).tMax).toBeCloseTo(2 * Math.PI, 15);
  });

  it('round-trips through storage and rejects bad data', () => {
    const s = withEntries(['sin(x)', '1/x'], { window: { xMin: -1, xMax: 2, yMin: -3, yMax: 4 } });
    s.entries[1]!.visible = false;
    expect(parseGraph(serializeGraph(s))).toEqual(s);
    expect(parseGraph('nope')).toEqual(createGraphState());
    const bad = parseGraph(JSON.stringify({ v: 1, kind: 'weird', window: { xMin: 3, xMax: 1, yMin: 0, yMax: 1 }, entries: [{ text: 5 }], tMin: 1, tMax: 0 }));
    expect(bad.kind).toBe('function');
    expect(bad.window).toEqual(createGraphState().window);
    expect(bad.entries[0]!.text).toBe('');
    expect(bad.tMax).toBeGreaterThan(bad.tMin);
  });

  it('calculator mode includes graph', () => {
    expect(parseCalculatorMode('graph')).toBe('graph');
  });
});
