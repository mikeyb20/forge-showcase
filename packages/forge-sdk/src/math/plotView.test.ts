// M-31 (AC-100): screen maths for the phone's SVG graph.
import { describe, expect, it } from 'vitest';
import { dragWindow, graphToPixel, pinchWindow, pixelToGraph, segmentsToSvgPath } from './plotView';
import { isValidWindow } from './plot';

const W = { xMin: -10, xMax: 10, yMin: -5, yMax: 5 };
const S = { width: 400, height: 200 };

describe('plotView (M-31)', () => {
  it('maps graph to pixels and back', () => {
    expect(graphToPixel(W, S, 0, 0)).toEqual([200, 100]);
    expect(graphToPixel(W, S, -10, 5)).toEqual([0, 0]);
    expect(graphToPixel(W, S, 10, -5)).toEqual([400, 200]);
    const [x, y] = pixelToGraph(W, S, 300, 50);
    expect([x, y]).toEqual([5, 2.5]);
  });

  it('builds one path for all segments, clamping far points', () => {
    const d = segmentsToSvgPath([[0, 0, 10, 5], [5, 1e9]], W, S);
    expect(d).toBe('M200 100 L400 0 M300 -100000 L300.5 -100000');
    expect(segmentsToSvgPath([], W, S)).toBe('');
  });

  it('drag moves the window with the fingers', () => {
    // Dragging right by a quarter of the width shows what was on the left.
    expect(dragWindow(W, S, 100, 0)).toEqual({ xMin: -15, xMax: 5, yMin: -5, yMax: 5 });
    // Dragging down shows what was above.
    expect(dragWindow(W, S, 0, 50)).toEqual({ xMin: -10, xMax: 10, yMin: -2.5, yMax: 7.5 });
  });

  it('pinch zooms about the fingers and stays valid', () => {
    const z = pinchWindow(W, S, 2, 300, 50);
    expect(z.xMin).toBeCloseTo(-2.5, 12);
    expect(z.xMax).toBeCloseTo(7.5, 12);
    expect(z.yMin).toBeCloseTo(-1.25, 12);
    expect(z.yMax).toBeCloseTo(3.75, 12);
    const [x, y] = pixelToGraph(z, S, 300, 50);
    expect(x).toBeCloseTo(5, 12);
    expect(y).toBeCloseTo(2.5, 12);
    expect(isValidWindow(pinchWindow(W, S, 0, 0, 0))).toBe(true);
    expect(isValidWindow(pinchWindow(W, S, 1e9, 10, 10))).toBe(true);
  });
});
