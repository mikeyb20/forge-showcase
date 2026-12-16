// Round 2, item 23 step 5a: a fourth value in the 3D graph, as animation (a playing slider)
// and as colour (colour by a second expression; complex functions w = f(z)).

import { describe, expect, it } from 'vitest';
import { createMathSession } from './evaluate';
import {
  colorTone,
  compile3D,
  compileColor3D,
  createGraph3D,
  frame3D,
  meshOf,
  parseGraph3D,
  DEFAULT_PARAMS3D,
  DEFAULT_RANGE3D,
  DEFAULT_VIEW3D,
  GRAPH3D_PRESETS,
  type ColorFn3D,
  type Shape3D,
} from './graph3d';
import { stepSlider, SLIDER_SWEEP_MS, type GraphSlider } from './graph2';
import { createGraphState, parseGraph, serializeGraph, syncSliders, type GraphState } from './graphState';

const session = createMathSession();
const size = { width: 800, height: 600 };

function shape(text: string): Shape3D {
  const r = compile3D(text, session);
  if (!r.ok) throw new Error(`${text}: ${r.error.message}`);
  return r.value;
}

function colorFn(text: string): ColorFn3D {
  const r = compileColor3D(text, session);
  if (!r.ok || !r.value) throw new Error(`colour ${text}`);
  return r.value;
}

const slider = (value: number): GraphSlider => ({ name: 'a', value, min: -10, max: 10, step: 0.1 });

describe('5a animation: stepping a playing slider (AC-269)', () => {
  it('moves one sweep (max − min) per SLIDER_SWEEP_MS at speed 1, scaled by speed', () => {
    expect(stepSlider(slider(0), 1, 50).value).toBeCloseTo((20 * 50) / SLIDER_SWEEP_MS, 12);
    expect(stepSlider(slider(0), 1, 50, 4).value).toBeCloseTo((4 * 20 * 50) / SLIDER_SWEEP_MS, 12);
    expect(stepSlider(slider(0), -1, 50, 0.5).value).toBeCloseTo((-0.5 * 20 * 50) / SLIDER_SWEEP_MS, 12);
  });

  it('bounces off max and min, flipping direction, and never leaves the range', () => {
    const up = stepSlider(slider(9.9), 1, 40); // +0.2 → 10.1 → bounced to 9.9
    expect(up.dir).toBe(-1);
    expect(up.value).toBeCloseTo(9.9, 12);
    const down = stepSlider(slider(-9.95), -1, 40);
    expect(down.dir).toBe(1);
    expect(down.value).toBeCloseTo(-9.85, 12);
    let s = slider(0);
    let dir: 1 | -1 = 1;
    for (let k = 0; k < 500; k++) {
      const r = stepSlider(s, dir, 16.7, 4);
      s = { ...s, value: r.value };
      dir = r.dir;
      expect(s.value).toBeGreaterThanOrEqual(-10);
      expect(s.value).toBeLessThanOrEqual(10);
    }
  });

  it('a long frame gap (hidden or stalled tab) counts as 100 ms; zero speed or time does nothing', () => {
    expect(stepSlider(slider(0), 1, 5000).value).toBeCloseTo((20 * 100) / SLIDER_SWEEP_MS, 12);
    expect(stepSlider(slider(3), 1, 16, 0)).toEqual({ value: 3, dir: 1 });
    expect(stepSlider(slider(3), 1, 0)).toEqual({ value: 3, dir: 1 });
    expect(stepSlider(slider(3), 1, NaN)).toEqual({ value: 3, dir: 1 });
  });
});

describe('5a colour: the mapping (AC-270)', () => {
  it('ramp spans lowest to highest; one value is the middle; NaN stays NaN', () => {
    expect(colorTone(2, 'ramp', 2, 6)).toBe(0);
    expect(colorTone(6, 'ramp', 2, 6)).toBe(1);
    expect(colorTone(5, 'ramp', 2, 6)).toBe(0.75);
    expect(colorTone(4, 'ramp', 4, 4)).toBe(0.5);
    expect(colorTone(NaN, 'ramp', 0, 1)).toBeNaN();
  });

  it('wheel reads radians, one turn = 0..1, wrapping negatives', () => {
    expect(colorTone(0, 'wheel', 0, 0)).toBe(0);
    expect(colorTone(Math.PI, 'wheel', 0, 0)).toBeCloseTo(0.5, 12);
    expect(colorTone(-Math.PI / 2, 'wheel', 0, 0)).toBeCloseTo(0.75, 12);
    expect(colorTone(5 * Math.PI, 'wheel', 0, 0)).toBeCloseTo(0.5, 12);
  });
});

describe('5a colour by a second expression (AC-270)', () => {
  it('each mesh node carries the colour value of its own point; min and max are recorded', () => {
    const m = meshOf(shape('z = x + y'), DEFAULT_RANGE3D, DEFAULT_PARAMS3D, 10, { fn: colorFn('x - y + z'), map: 'ramp' });
    expect(m.w).toBeDefined();
    let checked = 0;
    for (let k = 0; k < m.pts.length / 3; k++) {
      const [x, y, z] = [m.pts[3 * k]!, m.pts[3 * k + 1]!, m.pts[3 * k + 2]!];
      if (Number.isNaN(x)) {
        expect(m.w![k]).toBeNaN();
        continue;
      }
      expect(m.w![k]).toBeCloseTo(x - y + z, 12);
      checked++;
    }
    expect(checked).toBeGreaterThan(30);
    // On x + y = z within the box: x − y + z = 2x, so −10..10.
    expect(m.wMin).toBeCloseTo(-10, 12);
    expect(m.wMax).toBeCloseTo(10, 12);
    expect(m.wMap).toBe('ramp');
  });

  it('a parametric surface can be coloured by u and v, a curve by t', () => {
    const sphere = meshOf(shape('(3cos(u)sin(v), 3sin(u)sin(v), 3cos(v))'), DEFAULT_RANGE3D, DEFAULT_PARAMS3D, 8, { fn: colorFn('u + 10 v'), map: 'ramp' });
    const cells = 8;
    const k = 3 * (cells + 1) + 5; // i = 3, j = 5
    const u = (2 * Math.PI * 3) / cells;
    const v = (Math.PI * 5) / cells;
    expect(sphere.w![k]).toBeCloseTo(u + 10 * v, 12);
    const helix = meshOf(shape('(2cos(t), 2sin(t), t/3)'), DEFAULT_RANGE3D, DEFAULT_PARAMS3D, 4, { fn: colorFn('t'), map: 'ramp' });
    expect(helix.w![0]).toBeCloseTo(0, 12);
    expect(helix.w![helix.nu]).toBeCloseTo(4 * Math.PI, 12);
  });

  it('quads carry a tone in 0..1 and the map; without colour they carry none', () => {
    const plain = frame3D([meshOf(shape('z = x y / 5'), DEFAULT_RANGE3D, DEFAULT_PARAMS3D, 10)], DEFAULT_RANGE3D, DEFAULT_VIEW3D, size);
    expect(plain.quads.every((q) => q.tone === undefined)).toBe(true);
    const tinted = frame3D(
      [meshOf(shape('z = x y / 5'), DEFAULT_RANGE3D, DEFAULT_PARAMS3D, 10, { fn: colorFn('x'), map: 'ramp' })],
      DEFAULT_RANGE3D,
      DEFAULT_VIEW3D,
      size,
    );
    expect(tinted.quads.length).toBeGreaterThan(50);
    for (const q of tinted.quads) {
      expect(q.map).toBe('ramp');
      expect(q.tone!).toBeGreaterThanOrEqual(0);
      expect(q.tone!).toBeLessThanOrEqual(1);
    }
    // Colour by x: the quad with the smallest tone sits at the low-x side.
    expect(Math.min(...tinted.quads.map((q) => q.tone!))).toBeCloseTo(0.05, 12);
  });

  it('a bad colour expression is a named error; blank means none', () => {
    const bad = compileColor3D('nosuch(', session);
    expect(bad.ok).toBe(false);
    expect(compileColor3D('  ', session)).toEqual({ ok: true, value: null });
  });

  it('a free name in the colour expression gets a slider', () => {
    const sp = createGraph3D();
    sp.entries[0] = { text: 'z = x', visible: true, color: 'sin(k x)' };
    const g = syncSliders({ ...createGraphState(), kind: '3d', space: sp }, session);
    expect(g.sliders?.map((s) => s.name)).toEqual(['k']);
  });
});

describe('5a complex functions w = f(z) (AC-271)', () => {
  it('height is |w| and the colour value is the angle of w', () => {
    const s = shape('w = z^2 - 1');
    expect(s.kind).toBe('complex');
    if (s.kind !== 'complex') return;
    const out = new Float64Array(2);
    s.F(0, 1, out); // z = i: w = −2
    expect(out[0]).toBeCloseTo(2, 12);
    expect(Math.abs(out[1]!)).toBeCloseTo(Math.PI, 12);
    s.F(1, 1, out); // z = 1 + i: z² = 2i, w = −1 + 2i
    expect(out[0]).toBeCloseTo(Math.sqrt(5), 12);
    expect(out[1]).toBeCloseTo(Math.atan2(2, -1), 12);
  });

  it('meshes over the x, y box with the wheel; a pole is a hole, not an error', () => {
    const range = { ...DEFAULT_RANGE3D, xMin: -2, xMax: 2, yMin: -2, yMax: 2, zMin: 0, zMax: 4 };
    const m = meshOf(shape('w = 1/z'), range, DEFAULT_PARAMS3D, 4);
    expect(m.wMap).toBe('wheel');
    const centre = 2 * 5 + 2; // i = j = 2: z = 0
    expect(m.pts[3 * centre]).toBeNaN();
    expect(m.w![centre]).toBeNaN();
    const corner = 4 * 5 + 4; // z = 2 + 2i: 1/z has angle −π/4
    expect(m.pts[3 * corner + 2]).toBeCloseTo(1 / Math.hypot(2, 2), 12);
    expect(m.w![corner]).toBeCloseTo(-Math.PI / 4, 12);
  });

  it('wheel tones average by direction, so a quad across the −π/π seam is red-ish, not cyan', () => {
    // Near the negative real axis of w = z: angles just under π and just over −π.
    const range = { ...DEFAULT_RANGE3D, xMin: -3, xMax: -1, yMin: -0.5, yMax: 0.5, zMin: 0, zMax: 5 };
    const f = frame3D([meshOf(shape('w = z'), range, DEFAULT_PARAMS3D, 2)], range, DEFAULT_VIEW3D, size);
    for (const q of f.quads) expect(Math.min(q.tone!, 1 - q.tone!)).toBeGreaterThan(0.4);
  });

  it('w = f(z) in x or y, or giving a list, is a named error', () => {
    expect(compile3D('w = x + z', session).ok).toBe(false);
    expect(compile3D('w = [z, 1]', session).ok).toBe(false);
  });
});

describe('5a presets and saved state (AC-272, AC-273, AC-280)', () => {
  it('every preset compiles, with its colour', () => {
    for (const p of GRAPH3D_PRESETS) {
      const sp = createGraph3D();
      sp.entries[0] = p.entry;
      const g = syncSliders({ ...createGraphState(), kind: '3d', space: sp }, session);
      const vars = Object.fromEntries((g.sliders ?? []).map((s) => [s.name, s.value]));
      const live = { ...session, vars: { ...session.vars, ...vars } };
      const r = compile3D(p.entry.text, live);
      expect(r.ok, p.name).toBe(true);
      if (p.entry.color) expect(compileColor3D(p.entry.color, live).ok, p.name).toBe(true);
    }
  });

  it('colour fields round-trip; an old 3D graph without them still loads; junk is dropped', () => {
    const sp = createGraph3D();
    sp.entries[0] = { text: 'z = x', visible: true, color: 'y', colorMap: 'wheel' };
    sp.entries[1] = { text: 'z = y', visible: true };
    const g: GraphState = { ...createGraphState(), kind: '3d', space: sp };
    const back = parseGraph(serializeGraph(g));
    expect(back.space!.entries[0]).toEqual({ text: 'z = x', visible: true, color: 'y', colorMap: 'wheel' });
    expect(back.space!.entries[1]).toEqual({ text: 'z = y', visible: true });
    const junk = parseGraph3D({ entries: [{ text: 'z = x', color: 5, colorMap: 'rainbow' }] });
    expect(junk.entries[0]).toEqual({ text: 'z = x', visible: true });
  });

  it('a frame of the complex preset at the default mesh is well inside a frame (goal 16 ms, best of 12)', () => {
    const s = shape(GRAPH3D_PRESETS[0]!.entry.text);
    let best = Infinity;
    for (let k = 0; k < 12; k++) {
      const t0 = performance.now();
      frame3D([meshOf(s, DEFAULT_RANGE3D, DEFAULT_PARAMS3D, 40)], DEFAULT_RANGE3D, DEFAULT_VIEW3D, size);
      best = Math.min(best, performance.now() - t0);
    }
    // The goal is 16 ms (one 60 Hz frame); a busy shared test box can be several times slower,
    // so the test only catches a large regression. Best of 12, after a warm-up run.
    expect(best).toBeLessThan(48);
  });
});

describe('5a preset boxes', () => {
  it('every preset box is valid', () => {
    for (const p of GRAPH3D_PRESETS) if (p.range) expect(p.range.xMax > p.range.xMin && p.range.yMax > p.range.yMin && p.range.zMax > p.range.zMin, p.name).toBe(true);
  });
});
