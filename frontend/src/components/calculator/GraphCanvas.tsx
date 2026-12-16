import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import {
  formatReal,
  niceTicks,
  panWindow,
  zoomWindow,
  type CompiledFn,
  type PlotSegment,
  type Fill,
  type PlotWindow,
  type StatPlotShapes,
} from '@forge/sdk';

export interface GraphCurve {
  key: string;
  segments: PlotSegment[];
  /** CSS custom property holding the colour, e.g. "--color-accent" (a theme token). */
  colorVar: string;
  /** An inequality's shaded region (M-40, AC-230). */
  fill?: Fill;
  /** A point entry's points (AC-232). */
  points?: { xs: readonly number[]; ys: readonly number[] };
  /** A strict inequality's edge. */
  dashed?: boolean;
  /** Slope-field marks (M-41, AC-237): thin and faint, under the curves. */
  thin?: boolean;
}

export interface GraphMarker {
  x: number;
  y: number;
  label: string;
  colorVar?: string;
}

export interface GraphShade {
  f: CompiledFn;
  a: number;
  b: number;
  colorVar: string;
}

export interface GraphTrace {
  f: CompiledFn;
  colorVar: string;
  name: string;
}

export interface GraphPoints {
  xs: readonly number[];
  ys: readonly number[];
  colorVar: string;
}

interface GraphCanvasProps {
  window: PlotWindow;
  curves: GraphCurve[];
  /** A scatter plot of data points (AC-101), drawn as rings over the curves. */
  points?: GraphPoints | null;
  /** A histogram or box plot (M-39, AC-198), drawn under the curves' points. */
  statShapes?: StatPlotShapes | null;
  markers?: GraphMarker[];
  shade?: GraphShade | null;
  /** When set, moving over the graph (or the arrow keys) traces this curve (AC-96). */
  trace?: GraphTrace | null;
  onWindowChange: (w: PlotWindow) => void;
  /** Size used before layout is known (tests, first paint). */
  fallbackWidth?: number;
  fallbackHeight?: number;
}

const WHEEL_STEP = 1.0015; // zoom factor per wheel delta unit
const KEY_PAN = 0.1; // fraction of the window per arrow press

function cssColor(styles: CSSStyleDeclaration | null, name: string, fallback: string): string {
  const v = styles?.getPropertyValue(name).trim();
  return v ? v : fallback;
}

/**
 * Forge's own graph drawing (D-45: no chart library): grid, axes, labels, up to 6 curves in
 * theme colours, markers, a shaded area and a trace cursor, on a 2D canvas. Drag to pan, wheel
 * or pinch to zoom (AC-94). All point sampling happens in @forge/sdk; this only draws.
 */
export function GraphCanvas({
  window: win,
  curves,
  points = null,
  statShapes = null,
  markers = [],
  shade = null,
  trace = null,
  onWindowChange,
  fallbackWidth = 640,
  fallbackHeight = 420,
}: GraphCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: fallbackWidth, h: fallbackHeight });
  const [traceX, setTraceX] = useState<number | null>(null);
  const [themeTick, setThemeTick] = useState(0);
  // Latest window for pointer handlers that fire faster than React re-renders.
  const winRef = useRef(win);
  winRef.current = win;
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const dragged = useRef(false);

  // Follow the element's size.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (w > 0 && h > 0) setSize({ w, h });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Redraw when the theme (class or data-theme on <html>) changes.
  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return;
    const mo = new MutationObserver(() => setThemeTick((t) => t + 1));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
    return () => mo.disconnect();
  }, []);

  const toPx = useCallback(
    (x: number, y: number): [number, number] => [
      ((x - win.xMin) / (win.xMax - win.xMin)) * size.w,
      ((win.yMax - y) / (win.yMax - win.yMin)) * size.h,
    ],
    [win, size],
  );

  const fromPx = useCallback(
    (px: number, py: number, w: PlotWindow = winRef.current): [number, number] => [
      w.xMin + (px / size.w) * (w.xMax - w.xMin),
      w.yMax - (py / size.h) * (w.yMax - w.yMin),
    ],
    [size],
  );

  const traceY = trace && traceX !== null ? trace.f(traceX) : null;

  useEffect(() => {
    const canvas = canvasRef.current;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas?.getContext('2d') ?? null;
    } catch {
      ctx = null; // jsdom has no canvas
    }
    if (!canvas || !ctx) return;
    const dpr = globalThis.devicePixelRatio || 1;
    canvas.width = Math.round(size.w * dpr);
    canvas.height = Math.round(size.h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const styles = getComputedStyle(document.documentElement);
    const color = (name: string, fallback = '#888') => cssColor(styles, name, fallback);
    const { w, h } = size;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = color('--color-surface-secondary', '#111');
    ctx.fillRect(0, 0, w, h);

    // Grid and labels.
    const xt = niceTicks(win.xMin, win.xMax, Math.max(2, Math.round(w / 80)));
    const yt = niceTicks(win.yMin, win.yMax, Math.max(2, Math.round(h / 60)));
    ctx.lineWidth = 1;
    ctx.strokeStyle = color('--color-border-subtle', '#333');
    ctx.beginPath();
    for (const x of xt.ticks) {
      const px = Math.round(toPx(x, 0)[0]) + 0.5;
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
    }
    for (const y of yt.ticks) {
      const py = Math.round(toPx(0, y)[1]) + 0.5;
      ctx.moveTo(0, py);
      ctx.lineTo(w, py);
    }
    ctx.stroke();

    const [ox, oy] = toPx(0, 0);
    const axisX = Math.min(Math.max(ox, 0), w);
    const axisY = Math.min(Math.max(oy, 0), h);
    ctx.strokeStyle = color('--color-border-default', '#666');
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    if (ox >= 0 && ox <= w) {
      ctx.moveTo(ox, 0);
      ctx.lineTo(ox, h);
    }
    if (oy >= 0 && oy <= h) {
      ctx.moveTo(0, oy);
      ctx.lineTo(w, oy);
    }
    ctx.stroke();

    ctx.fillStyle = color('--color-text-muted', '#999');
    ctx.font = '11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    const labelY = Math.min(axisY + 4, h - 14);
    for (const x of xt.ticks) {
      const px = toPx(x, 0)[0];
      if (x === 0 || px < 14 || px > w - 14) continue; // no half-cut labels at the edges
      ctx.fillText(formatReal(x, 6), px, labelY);
    }
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const labelX = Math.min(axisX + 4, w - 40);
    for (const y of yt.ticks) {
      const py = toPx(0, y)[1];
      if (y === 0 || py < 8 || py > h - 8) continue;
      ctx.fillText(formatReal(y, 6), labelX, py);
    }

    // Shaded area (AC-97 area).
    if (shade) {
      const n = 200;
      ctx.beginPath();
      ctx.moveTo(...toPx(shade.a, 0));
      for (let k = 0; k <= n; k++) {
        const x = shade.a + ((shade.b - shade.a) * k) / n;
        const y = shade.f(x);
        if (Number.isFinite(y)) ctx.lineTo(...clampPx(toPx(x, y), h));
      }
      ctx.lineTo(...toPx(shade.b, 0));
      ctx.closePath();
      ctx.globalAlpha = 0.25;
      ctx.fillStyle = color(shade.colorVar);
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    // Curves.
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    // Inequality shading under every curve (AC-230).
    for (const c of curves) {
      if (!c.fill) continue;
      ctx.fillStyle = color(c.colorVar);
      ctx.globalAlpha = 0.2;
      // One path, filled once, so overlapping cell edges do not double the shade.
      ctx.beginPath();
      for (const r of c.fill.rects) {
        const [x0, y0] = clampPx(toPx(r.x0, r.y1), h);
        const [x1, y1] = clampPx(toPx(r.x1, r.y0), h);
        ctx.rect(Math.floor(x0), Math.floor(y0), Math.ceil(x1) - Math.floor(x0), Math.ceil(y1) - Math.floor(y0));
      }
      ctx.fill('nonzero');
      for (const poly of c.fill.polygons) {
        ctx.beginPath();
        for (let i = 0; i < poly.length; i += 2) {
          const [px, py] = clampPx(toPx(poly[i]!, poly[i + 1]!), h);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    // Slope-field marks: one path per field, thin and faint (AC-237).
    for (const c of curves) {
      if (!c.thin) continue;
      ctx.strokeStyle = color(c.colorVar);
      ctx.lineWidth = 1;
      ctx.globalAlpha = 0.55;
      ctx.beginPath();
      for (const seg of c.segments) {
        if (seg.length < 4) continue;
        const [ax, ay] = clampPx(toPx(seg[0]!, seg[1]!), h);
        const [bx, by] = clampPx(toPx(seg[2]!, seg[3]!), h);
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.lineWidth = 2;

    for (const c of curves) {
      if (c.thin) continue;
      ctx.strokeStyle = color(c.colorVar);
      ctx.fillStyle = ctx.strokeStyle;
      ctx.setLineDash(c.dashed ? [6, 4] : []);
      if (c.points) {
        const n = Math.min(c.points.xs.length, c.points.ys.length);
        for (let i = 0; i < n; i++) {
          const [px, py] = toPx(c.points.xs[i]!, c.points.ys[i]!);
          if (px < -6 || px > w + 6 || py < -6 || py > h + 6) continue;
          ctx.beginPath();
          ctx.arc(px, py, 4, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      for (const seg of c.segments) {
        if (seg.length === 2) {
          const [px, py] = toPx(seg[0]!, seg[1]!);
          ctx.fillRect(px - 1, py - 1, 2, 2);
          continue;
        }
        ctx.beginPath();
        for (let i = 0; i < seg.length; i += 2) {
          const [px, py] = clampPx(toPx(seg[i]!, seg[i + 1]!), h);
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
    }
    ctx.setLineDash([]);

    // Histogram bars or a box plot (AC-198).
    if (statShapes) {
      const ink = color('--color-accent', '#c87533');
      ctx.strokeStyle = ink;
      ctx.fillStyle = ink;
      ctx.lineWidth = 1.5;
      for (const r of statShapes.rects) {
        const [x0, y0] = clampPx(toPx(r.x0, r.y0), h);
        const [x1, y1] = clampPx(toPx(r.x1, r.y1), h);
        ctx.globalAlpha = 0.3;
        ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
        ctx.globalAlpha = 1;
        ctx.strokeRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
      }
      ctx.lineWidth = 2;
      for (const l of statShapes.lines) {
        ctx.beginPath();
        ctx.moveTo(...clampPx(toPx(l.x0, l.y0), h));
        ctx.lineTo(...clampPx(toPx(l.x1, l.y1), h));
        ctx.stroke();
      }
      for (const p of statShapes.points) {
        const [px, py] = toPx(p.x, p.y);
        ctx.beginPath();
        ctx.arc(px, py, 4, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Scatter points.
    if (points) {
      ctx.strokeStyle = color(points.colorVar);
      ctx.lineWidth = 2;
      const n = Math.min(points.xs.length, points.ys.length);
      for (let i = 0; i < n; i++) {
        const [px, py] = toPx(points.xs[i]!, points.ys[i]!);
        if (px < -5 || px > w + 5 || py < -5 || py > h + 5) continue;
        ctx.beginPath();
        ctx.arc(px, py, 3.5, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Markers.
    ctx.font = '12px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    for (const m of markers) {
      const [px, py] = toPx(m.x, m.y);
      if (px < -10 || px > w + 10 || py < -10 || py > h + 10) continue;
      ctx.fillStyle = color(m.colorVar ?? '--color-text-primary', '#fff');
      ctx.beginPath();
      ctx.arc(px, py, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = color('--color-text-primary', '#fff');
      ctx.fillText(m.label, Math.min(px + 6, w - 120), Math.max(py - 4, 14));
    }

    // Trace cursor.
    if (trace && traceX !== null) {
      const [px] = toPx(traceX, 0);
      ctx.strokeStyle = color('--color-text-muted', '#999');
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, h);
      ctx.stroke();
      ctx.setLineDash([]);
      if (traceY !== null && Number.isFinite(traceY)) {
        const [, py] = toPx(traceX, traceY);
        ctx.fillStyle = color(trace.colorVar);
        ctx.beginPath();
        ctx.arc(px, py, 5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }, [win, size, curves, points, statShapes, markers, shade, trace, traceX, traceY, toPx, themeTick]);

  // Wheel zoom needs a non-passive listener to stop the page scrolling.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const [cx, cy] = fromPx(e.clientX - r.left, e.clientY - r.top);
      onWindowChange(zoomWindow(winRef.current, Math.pow(WHEEL_STEP, e.deltaY), cx, cy));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [fromPx, onWindowChange]);

  function local(e: PointerEvent<HTMLCanvasElement>): { x: number; y: number } {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function onPointerDown(e: PointerEvent<HTMLCanvasElement>) {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, local(e));
    dragged.current = false;
  }

  function onPointerMove(e: PointerEvent<HTMLCanvasElement>) {
    const p = local(e);
    const map = pointers.current;
    const prev = map.get(e.pointerId);
    if (!prev) {
      if (trace) setTraceX(fromPx(p.x, p.y)[0]); // hover traces
      return;
    }
    if (map.size === 1) {
      const w = winRef.current;
      const dx = ((p.x - prev.x) / size.w) * (w.xMax - w.xMin);
      const dy = ((p.y - prev.y) / size.h) * (w.yMax - w.yMin);
      if (dx !== 0 || dy !== 0) {
        dragged.current = true;
        onWindowChange(panWindow(w, -dx, dy));
      }
    } else if (map.size === 2) {
      const other = [...map.entries()].find(([id]) => id !== e.pointerId)![1];
      const before = Math.hypot(prev.x - other.x, prev.y - other.y);
      const after = Math.hypot(p.x - other.x, p.y - other.y);
      if (before > 0 && after > 0) {
        const [cx, cy] = fromPx((p.x + other.x) / 2, (p.y + other.y) / 2);
        onWindowChange(zoomWindow(winRef.current, before / after, cx, cy));
      }
    }
    map.set(e.pointerId, p);
  }

  function onPointerUp(e: PointerEvent<HTMLCanvasElement>) {
    const p = local(e);
    pointers.current.delete(e.pointerId);
    if (trace && !dragged.current) setTraceX(fromPx(p.x, p.y)[0]); // tap to trace on touch
  }

  function onKeyDown(e: KeyboardEvent<HTMLCanvasElement>) {
    const w = winRef.current;
    const spanX = w.xMax - w.xMin;
    const spanY = w.yMax - w.yMin;
    if (trace && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      const step = spanX / size.w;
      const start = traceX ?? (w.xMin + w.xMax) / 2;
      setTraceX(start + (e.key === 'ArrowLeft' ? -step : step));
      return;
    }
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-spanX * KEY_PAN, 0],
      ArrowRight: [spanX * KEY_PAN, 0],
      ArrowUp: [0, spanY * KEY_PAN],
      ArrowDown: [0, -spanY * KEY_PAN],
    };
    const m = moves[e.key];
    if (m) {
      e.preventDefault();
      onWindowChange(panWindow(w, m[0], m[1]));
    } else if (e.key === '+' || e.key === '=') {
      onWindowChange(zoomWindow(w, 0.5));
    } else if (e.key === '-') {
      onWindowChange(zoomWindow(w, 2));
    }
  }

  return (
    <div>
      <canvas
        ref={canvasRef}
        role="img"
        aria-label="Graph. Drag to move, wheel or pinch to zoom, arrow keys to move or trace."
        tabIndex={0}
        className="block w-full h-[26rem] rounded-md border border-border-default touch-none cursor-crosshair focus:outline-none focus:ring-1 focus:ring-accent/50"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={(e) => pointers.current.delete(e.pointerId)}
        onPointerLeave={(e) => {
          if (!pointers.current.has(e.pointerId) && trace && e.pointerType === 'mouse') setTraceX(null);
        }}
        onKeyDown={onKeyDown}
      />
      {trace && (
        <p aria-live="polite" aria-label="Trace" className="mt-1 text-sm font-mono text-text-secondary min-h-5">
          {traceX === null
            ? `Trace ${trace.name}: move over the graph or use ← →`
            : `${trace.name}: x = ${formatReal(traceX, 8)}, y = ${
                traceY !== null && Number.isFinite(traceY) ? formatReal(traceY, 8) : 'undefined'
              }`}
        </p>
      )}
    </div>
  );
}

// Keep far-off points at a drawable distance so the canvas never sees huge coordinates.
function clampPx([x, y]: [number, number], h: number): [number, number] {
  const lim = h * 50;
  return [x, Math.max(-lim, Math.min(h + lim, y))];
}
