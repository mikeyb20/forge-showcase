import { describe, expect, it } from 'vitest';
import { createGraph3D, createGraphState, type GraphState } from '@forge/sdk';
import { isLandscape, landscapeFormulas, landscapeLayout, orientationFor } from './graphLandscape.ts';

const none = { top: 0, right: 0, bottom: 0, left: 0 };

describe('calculator landscape (E15)', () => {
  it('Calculator: landscape splits graph and formula list (E15)', () => {
    // A54 in landscape: 915 × 412 dp, the 3-button bar on the right, the cut-out on the left.
    const insets = { top: 0, right: 48, bottom: 0, left: 32 };
    expect(isLandscape(915, 412)).toBe(true);
    expect(isLandscape(412, 915)).toBe(false);
    const l = landscapeLayout(915, 412, insets);
    // The graph runs the full height inside the safe area, less the edge padding.
    expect(l.graph.height).toBe(412 - 2 * l.pad);
    // Graph, list and the three gaps fill exactly the width between the insets.
    expect(l.graph.width + l.list.width + 3 * l.pad).toBe(915 - 32 - 48);
    // The graph gets the larger share; the list stays readable.
    expect(l.graph.width).toBeGreaterThan(l.list.width);
    expect(l.list.width).toBeGreaterThanOrEqual(180);
    expect(l.list.width).toBeLessThanOrEqual(320);

    const g: GraphState = createGraphState();
    g.entries[0] = { ...g.entries[0]!, text: 'sin(x)' };
    g.entries[2] = { ...g.entries[2]!, text: 'x^2', visible: false };
    expect(landscapeFormulas(g)).toEqual([
      { index: 0, label: 'y1 =', text: 'sin(x)', visible: true },
      { index: 2, label: 'y3 =', text: 'x^2', visible: false },
    ]);
  });

  it('never lets the list take more than half of a narrow screen', () => {
    const l = landscapeLayout(400, 300, none);
    expect(l.list.width).toBeLessThanOrEqual(l.graph.width);
    expect(l.graph.width + l.list.width + 3 * l.pad).toBe(400);
  });

  it('lists a parametric entry as its x and y parts', () => {
    const g: GraphState = { ...createGraphState(), kind: 'parametric' };
    g.entries[1] = { ...g.entries[1]!, text: 'cos(t)', textY: 'sin(t)' };
    expect(landscapeFormulas(g)).toEqual([{ index: 1, label: 'x2, y2 =', text: 'cos(t), sin(t)', visible: true }]);
  });

  it('lists the 3D surfaces in landscape (E16)', () => {
    const space = createGraph3D();
    space.entries[1] = { text: 'sin(x)*cos(y)', visible: true };
    const g: GraphState = { ...createGraphState(), kind: '3d', space };
    g.entries[0] = { ...g.entries[0]!, text: 'x^2' }; // the 2D entries are kept but not listed
    expect(landscapeFormulas(g)).toEqual([{ index: 1, label: 'z2 =', text: 'sin(x)*cos(y)', visible: true }]);
  });

  it('only the focused Graph tab may turn; the rest of the app stays portrait', () => {
    expect(orientationFor('graph', true)).toBe('free');
    expect(orientationFor('graph', false)).toBe('portrait');
    expect(orientationFor('scientific', true)).toBe('portrait');
    expect(orientationFor('basic', true)).toBe('portrait');
  });
});
