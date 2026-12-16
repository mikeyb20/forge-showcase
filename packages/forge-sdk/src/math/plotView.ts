// packages/forge-sdk/src/math/plotView.ts
// Screen maths for drawing a graph on a surface of width × height pixels (y down): mapping
// between graph and pixel coordinates, SVG path text for sampled segments, and the windows a
// drag or a pinch produce. Pure, so the phone's SVG GraphView (M-31) is tested in plain Node.

import type { PlotSegment, PlotWindow } from './plot';

export interface PlotSize {
  width: number;
  height: number;
}

export function graphToPixel(w: PlotWindow, size: PlotSize, x: number, y: number): [number, number] {
  return [((x - w.xMin) / (w.xMax - w.xMin)) * size.width, ((w.yMax - y) / (w.yMax - w.yMin)) * size.height];
}

export function pixelToGraph(w: PlotWindow, size: PlotSize, px: number, py: number): [number, number] {
  return [w.xMin + (px / size.width) * (w.xMax - w.xMin), w.yMax - (py / size.height) * (w.yMax - w.yMin)];
}

// Far-off points are clamped so a path never holds huge numbers (1/x near 0).
const LIMIT = 1e5;
const clamp = (v: number) => (v > LIMIT ? LIMIT : v < -LIMIT ? -LIMIT : v);
const r1 = (v: number) => Math.round(clamp(v) * 10) / 10;

/** One SVG path ("M x y L x y …") for all segments; a lone point becomes a tiny dash. */
export function segmentsToSvgPath(segments: readonly PlotSegment[], w: PlotWindow, size: PlotSize): string {
  const parts: string[] = [];
  for (const seg of segments) {
    if (seg.length < 2) continue;
    for (let i = 0; i < seg.length; i += 2) {
      const [px, py] = graphToPixel(w, size, seg[i]!, seg[i + 1]!);
      parts.push(`${i === 0 ? 'M' : 'L'}${r1(px)} ${r1(py)}`);
    }
    if (seg.length === 2) {
      const [px, py] = graphToPixel(w, size, seg[0]!, seg[1]!);
      parts.push(`L${r1(px + 0.5)} ${r1(py)}`);
    }
  }
  return parts.join(' ');
}

/** The window after dragging the content by (dx, dy) pixels from `start`. */
export function dragWindow(start: PlotWindow, size: PlotSize, dx: number, dy: number): PlotWindow {
  const gx = (dx / size.width) * (start.xMax - start.xMin);
  const gy = (dy / size.height) * (start.yMax - start.yMin);
  return { xMin: start.xMin - gx, xMax: start.xMax - gx, yMin: start.yMin + gy, yMax: start.yMax + gy };
}

/**
 * The window after a pinch of `scale` (2 = fingers twice as far apart, zoom in) about the
 * focal pixel, from `start`. The point under the fingers stays under them. Scale is limited
 * so one gesture cannot collapse the view.
 */
export function pinchWindow(start: PlotWindow, size: PlotSize, scale: number, fx: number, fy: number): PlotWindow {
  const s = Math.min(Math.max(scale, 0.02), 50);
  const [cx, cy] = pixelToGraph(start, size, fx, fy);
  const f = 1 / s;
  return {
    xMin: cx - (cx - start.xMin) * f,
    xMax: cx + (start.xMax - cx) * f,
    yMin: cy - (cy - start.yMin) * f,
    yMax: cy + (start.yMax - cy) * f,
  };
}
