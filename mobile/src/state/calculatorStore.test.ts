import { beforeEach, describe, expect, test, vi } from 'vitest';

const { store, mockAsyncStorage } = vi.hoisted(() => {
  const store = new Map<string, string>();
  return {
    store,
    mockAsyncStorage: {
      getItem: vi.fn(async (k: string) => store.get(k) ?? null),
      setItem: vi.fn(async (k: string, v: string) => {
        store.set(k, v);
      }),
    },
  };
});

vi.mock('@react-native-async-storage/async-storage', () => ({ default: mockAsyncStorage }));

import {
  CALC_MODE_KEY,
  CALC_STORAGE_KEY,
  GRAPH_STORAGE_KEY,
  createGraphState,
  createScientificState,
  parseGraph,
  serializeGraph,
  runScientificLine,
  serializeScientific,
  setScientificAngle,
} from '@forge/sdk';
import { CalculatorStore } from './calculatorStore.ts';

beforeEach(() => {
  store.clear();
  mockAsyncStorage.getItem.mockClear();
  mockAsyncStorage.setItem.mockClear();
});

describe('CalculatorStore (AC-90 on the phone)', () => {
  test('defaults to basic mode and an empty scientific state', async () => {
    const s = new CalculatorStore();
    const snap = await s.hydrate();
    expect(snap.mode).toBe('basic');
    expect(snap.scientific.history).toEqual([]);
  });

  test('writes mode and state through, and a new store reads them back', async () => {
    const a = new CalculatorStore();
    a.setMode('scientific');
    let st = runScientificLine(createScientificState(), 'q = 3');
    st = setScientificAngle(runScientificLine(st, 'q^2'), 'deg');
    a.setScientific(st);
    await Promise.resolve();
    expect(store.get(CALC_MODE_KEY)).toBe('scientific');

    const b = new CalculatorStore();
    const snap = await b.hydrate();
    expect(snap.mode).toBe('scientific');
    expect(snap.scientific.history.map((e) => e.output)).toEqual(['q = 3', '9']);
    expect(snap.scientific.session.angle).toBe('deg');
    expect(runScientificLine(snap.scientific, 'q + 1').history.at(-1)!.output).toBe('4');
  });

  test('uses the same storage format as the web page', async () => {
    const st = runScientificLine(createScientificState(), '2+2');
    store.set(CALC_STORAGE_KEY, serializeScientific(st));
    const snap = await new CalculatorStore().hydrate();
    expect(snap.scientific.history[0]!.output).toBe('4');
  });

  test('a write during hydration wins over the stored value', async () => {
    store.set(CALC_MODE_KEY, 'scientific');
    const s = new CalculatorStore();
    const p = s.hydrate();
    s.setMode('basic');
    expect((await p).mode).toBe('basic');
  });

  test('corrupt storage or a failing read falls back to defaults', async () => {
    store.set(CALC_STORAGE_KEY, '{nope');
    expect((await new CalculatorStore().hydrate()).scientific.history).toEqual([]);
    mockAsyncStorage.getItem.mockRejectedValueOnce(new Error('disk'));
    expect((await new CalculatorStore().hydrate()).mode).toBe('basic');
  });

  test('hydrate is memoised', async () => {
    const s = new CalculatorStore();
    await s.hydrate();
    await s.hydrate();
    expect(mockAsyncStorage.getItem).toHaveBeenCalledTimes(3); // mode + state + graph, once
  });
});

describe('CalculatorStore graph (M-31, AC-100)', () => {
  test('graph mode and curves survive a restart, in the web format', async () => {
    const a = new CalculatorStore();
    await a.hydrate();
    a.setMode('graph');
    const g = createGraphState();
    g.entries[0] = { text: 'sin(x)', textY: '', visible: true };
    a.setGraph(g);
    await Promise.resolve();
    expect(parseGraph(store.get(GRAPH_STORAGE_KEY)).entries[0]!.text).toBe('sin(x)');
    const b = new CalculatorStore();
    const snap = await b.hydrate();
    expect(snap.mode).toBe('graph');
    expect(snap.graph.entries[0]!.text).toBe('sin(x)');
  });

  test('a graph change made while hydrating wins over the stored one', async () => {
    store.set(GRAPH_STORAGE_KEY, serializeGraph(createGraphState()));
    const s = new CalculatorStore();
    const pending = s.hydrate();
    const g = createGraphState();
    g.entries[1] = { text: 'x^2', textY: '', visible: true };
    s.setGraph(g);
    const snap = await pending;
    expect(snap.graph.entries[1]!.text).toBe('x^2');
  });
});

describe('AC-166 Tools > Send to graph on the phone', () => {
  test('puts the fit and its points on the graph and opens graph mode', async () => {
    const { runRegression, createScientificState: fresh } = await import('@forge/sdk');
    const s = new CalculatorStore();
    await s.hydrate();
    const fit = runRegression('linear', '1, 2, 3', '2, 4, 6', fresh().session);
    if (!fit.ok || !fit.data) throw new Error('fit failed');
    s.sendFit(fit.data);
    expect(s.get().mode).toBe('graph');
    expect(s.get().graph.entries.some((e) => e.text === '2*x')).toBe(true);
    expect(s.get().graph.scatter?.xs).toEqual([1, 2, 3]);
    expect(store.get(CALC_MODE_KEY)).toBe('graph');
    expect(parseGraph(store.get(GRAPH_STORAGE_KEY) ?? null).scatter?.ys).toEqual([2, 4, 6]);
  });
});

describe('AC-198 Stats > Send to graph on the phone', () => {
  test('puts a histogram on the graph, opens graph mode and survives a restart', async () => {
    const { runStatsTool, statPlotShapes, createScientificState: fresh } = await import('@forge/sdk');
    const s = new CalculatorStore();
    await s.hydrate();
    const r = runStatsTool('histogram', { x: '1, 2, 2, 3, 3, 3, 4, 4, 5, 10', width: '2', start: '0' }, fresh().session);
    if (!r.ok || !r.data?.plot) throw new Error('histogram failed');
    s.sendPlot(r.data.plot);
    expect(s.get().mode).toBe('graph');
    const stored = parseGraph(store.get(GRAPH_STORAGE_KEY) ?? null).statPlot;
    expect(stored?.kind).toBe('histogram');
    expect(statPlotShapes(stored!).rects.map((b) => b.y1)).toEqual([1, 5, 3, 1]);
    expect(s.get().graph.window.yMin).toBeLessThan(0);
  });

  test('AC-197 the phone Stats runner gives the same rows as the web (shared SDK)', async () => {
    const { runStatsTool, createScientificState: fresh } = await import('@forge/sdk');
    const r = runStatsTool('chi2gof', { obs: '18, 22, 30, 30', exp: '25, 25, 25, 25', alpha: '0.05' }, fresh().session);
    expect(r.ok && Object.fromEntries(r.rows.map((x) => [x.label, x.value]))).toMatchObject({ 'χ²': '4.32', df: '3', p: '0.228918864336', 'at α = 0.05': 'Do not reject H₀' });
  });
});

describe('M-40 graphing 2 on the phone', () => {
  test('AC-231 AC-233 sliders are stored with the graph and survive a restart', async () => {
    const { syncSliders, setSlider, createGraphState, createScientificState: fresh } = await import('@forge/sdk');
    const s = new CalculatorStore();
    await s.hydrate();
    const g0 = createGraphState();
    g0.entries[0] = { text: 'a*x^2 + b', textY: '', visible: true };
    const g = setSlider(syncSliders(g0, fresh().session), 'a', { value: 2 });
    s.setGraph(g);
    const again = new CalculatorStore();
    await again.hydrate();
    expect(again.get().graph.sliders?.map((x) => [x.name, x.value])).toEqual([
      ['a', 2],
      ['b', 1],
    ]);
  });

  test('AC-229 AC-230 the phone sample count (300) still draws implicit curves and shading', async () => {
    const { compileGraph, entryExtras, sampleCurve, createGraphState, createScientificState: fresh } = await import('@forge/sdk');
    const g = createGraphState();
    g.entries[0] = { text: 'x^2 + y^2 = 16', textY: '', visible: true };
    g.entries[1] = { text: 'y < sin(x)', textY: '', visible: true };
    const c = compileGraph(g, fresh().session);
    expect(sampleCurve(g, c[0]!, 300, fresh().session)).toHaveLength(1);
    const ex = entryExtras(g, c[1]!, 300);
    expect(ex.dashed).toBe(true);
    expect(ex.fill!.polygons.length).toBeGreaterThan(0);
  });
});

describe('M-40 part 2 on the phone', () => {
  test('AC-253 AC-254 derivative, tangent and sequence settings survive a restart', async () => {
    const { createGraphState, setSequenceRange, compileGraph, entryExtras, createScientificState: fresh } = await import('@forge/sdk');
    const s = new CalculatorStore();
    await s.hydrate();
    let g = createGraphState();
    g.entries[0] = { text: 'x^2', textY: '', visible: true, derivative: true, tangentAt: '1' };
    g.entries[1] = { text: 'u(n) = 2n', textY: '', visible: true };
    g = setSequenceRange(g, 1, 4);
    s.setGraph(g);
    const again = new CalculatorStore();
    await again.hydrate();
    const back = again.get().graph;
    expect(back.entries[0]).toMatchObject({ derivative: true, tangentAt: '1' });
    expect(back.seqRange).toEqual({ nMin: 1, nMax: 4 });
    const c = compileGraph(back, fresh().session);
    expect(entryExtras(back, c[0]!, 300, fresh().session).tangent?.slope).toBeCloseTo(2, 8);
    expect(entryExtras(back, c[1]!, 300, fresh().session).sequence?.values).toEqual([2, 4, 6, 8]);
  });
});

describe('M-41 ODEs on the phone', () => {
  test('AC-239 Tools > ODE > Send to graph puts the slope field on the graph and survives a restart', async () => {
    const { runOde, compileGraph, entryExtras, sampleCurve, createScientificState: fresh } = await import('@forge/sdk');
    const s = new CalculatorStore();
    await s.hydrate();
    const r = runOde('-y', '0', '2', '3', '3', fresh().session);
    if (!r.ok || !r.data) throw new Error('ode failed');
    expect(r.rows.map((x) => x.label)).toEqual(['y(0)', 'y(1)', 'y(2)', 'y(3)']);
    s.sendOde(r.data);
    expect(s.get().mode).toBe('graph');
    const again = new CalculatorStore();
    await again.hydrate();
    const g = again.get().graph;
    expect(g.entries[0]!.text).toBe("y' = -y; (0, 2)");
    const c = compileGraph(g, fresh().session);
    expect(entryExtras(g, c[0]!, 300, fresh().session, 0.75).field!.length).toBeGreaterThan(50);
    expect(sampleCurve(g, c[0]!, 300, fresh().session)).toHaveLength(1);
  });

  test('AC-240 the phone ODE tool names a blow-up', async () => {
    const { runOde, createScientificState: fresh } = await import('@forge/sdk');
    const r = runOde('y^2', '0', '1', '2', '', fresh().session);
    expect(r.ok ? '' : r.error).toMatch(/blows up near x = 1/);
  });
});

describe('M-42 3D graphs on the phone (web first)', () => {
  test('AC-245 a 3D graph from the web passes through the phone store unchanged', async () => {
    const { createGraph3D, createGraphState, syncSliders, createScientificState: fresh } = await import('@forge/sdk');
    const space = createGraph3D();
    space.entries[0] = { text: 'z = a sin(x)', visible: true };
    space.view = { yaw: 120, pitch: 10, zoom: 1.5 };
    const web = syncSliders({ ...createGraphState(), kind: '3d' as const, space }, fresh().session);
    store.set(GRAPH_STORAGE_KEY, serializeGraph(web));
    const s = new CalculatorStore();
    await s.hydrate();
    expect(s.get().graph.kind).toBe('3d');
    // A phone edit elsewhere in the graph keeps the 3D part as it was.
    s.setGraph({ ...s.get().graph, tMax: 5 });
    const back = parseGraph(store.get(GRAPH_STORAGE_KEY) ?? null);
    expect(back.space).toEqual(space);
    expect(back.sliders?.map((x) => x.name)).toEqual(['a']);
  });
});

describe('fix 23 (5b) 4D graphs on the phone (web first)', () => {
  test('a 4D graph from the web passes through the phone store unchanged', async () => {
    const { createGraph4D, applyGallery4D, GRAPH4D_GALLERY, createGraphState } = await import('@forge/sdk');
    const hyper = applyGallery4D(createGraph4D(), GRAPH4D_GALLERY[0]!);
    store.set(GRAPH_STORAGE_KEY, serializeGraph({ ...createGraphState(), kind: '4d' as const, hyper }));
    const s = new CalculatorStore();
    await s.hydrate();
    expect(s.get().graph.kind).toBe('4d');
    s.setGraph({ ...s.get().graph, tMax: 5 });
    const back = parseGraph(store.get(GRAPH_STORAGE_KEY) ?? null);
    expect(back.hyper).toEqual(hyper);
  });
});

describe('M-43 finance on the phone', () => {
  test('AC-251 the phone Finance runners give the same rows as the web (shared SDK)', async () => {
    const { runTvm, runCashFlow, runAmortization, createScientificState: fresh } = await import('@forge/sdk');
    const s = fresh().session;
    const t = runTvm({ n: '300', i: '5', pv: '250000', pmt: '', fv: '0' }, '12', '2', false, s);
    expect(t.ok && t.rows.find((r) => r.label === 'PMT (solved)')?.value).toBe('-1454.01246259');
    const c = runCashFlow('', '-100', '39, 59, 55, 20', s);
    expect(c.ok && c.rows).toEqual([{ label: 'IRR %', value: '28.094842116' }]);
    const a = runAmortization('6', '10000', '-300', '1', '2', '12', '', true, s);
    expect(a.ok && a.data?.rows[0]).toMatchObject({ interest: 0, principal: -300, balance: 9700 });
  });
});
