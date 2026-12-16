import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { formatReal, frame3D, pick3D, rotateView, zoomView, type Frame3D, type Mesh3D, type Range3D, type View3D } from '@forge/sdk';

interface Graph3DCanvasProps {
  meshes: readonly (Mesh3D | null)[];
  range: Range3D;
  view: View3D;
  onViewChange: (view: View3D) => void;
  /** CSS custom properties for each entry's edges, e.g. "--color-accent". */
  colorVars: readonly string[];
}

const WHEEL_STEP = 1.0015;

function cssColor(styles: CSSStyleDeclaration | null, name: string, fallback: string): string {
  const v = styles?.getPropertyValue(name).trim();
  return v ? v : fallback;
}

// "#rgb" or "#rrggbb" to [r, g, b]; null for anything else.
function rgb(hex: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join('') : m[1]!;
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** RGB of a hue (0..1 of a turn) at 70% saturation, 50% lightness: the colour wheel. */
function wheel(turn: number): [number, number, number] {
  const h = turn * 6;
  const c = 0.7 * 255; // chroma at L 0.5, S 0.7
  const m = 0.15 * 255;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const [r, g, b] = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
  return [r + m, g + m, b + m];
}

/**
 * A cell's fill: by its colour value when it has one (ramp between the two theme tokens, or
 * the wheel), else by height; darkened by the light.
 */
function fill(tone: number | undefined, map: 'ramp' | 'wheel' | undefined, height: number, shade: number, lo: number[], hi: number[]): string {
  const byTone = tone !== undefined && !Number.isNaN(tone);
  const base = byTone && map === 'wheel' ? wheel(tone) : [0, 1, 2].map((i) => lo[i]! + (hi[i]! - lo[i]!) * (byTone ? tone : height));
  const c = base.map((v) => Math.round(v * shade));
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

/**
 * Forge's own 3D drawing (M-42, AC-241/242/244): the SDK projects, shades and sorts the mesh
 * (graph3d.ts); this paints the quads back to front on a 2D canvas, colour by height between
 * two theme tokens, darkened by the light. Drag turns, wheel or pinch zooms, hover reads (x, y, z).
 */
export function Graph3DCanvas({ meshes, range, view, onViewChange, colorVars }: Graph3DCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 640, height: 420 });
  const [themeTick, setThemeTick] = useState(0);
  const [hover, setHover] = useState<{ x: number; y: number; z: number } | null>(null);
  const viewRef = useRef(view);
  useEffect(() => {
    viewRef.current = view;
  }, [view]);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  // Several moves can land before a re-render: keep the newest view here too.
  const change = useCallback(
    (next: View3D) => {
      viewRef.current = next;
      onViewChange(next);
    },
    [onViewChange],
  );

  useEffect(() => {
    const el = canvasRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth > 0 && el.clientHeight > 0) setSize({ width: el.clientWidth, height: el.clientHeight });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return;
    const mo = new MutationObserver(() => setThemeTick((t) => t + 1));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
    return () => mo.disconnect();
  }, []);

  const frame: Frame3D = useMemo(() => frame3D(meshes, range, view, size), [meshes, range, view, size]);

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
    canvas.width = Math.round(size.width * dpr);
    canvas.height = Math.round(size.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const styles = getComputedStyle(document.documentElement);
    const color = (name: string, fallback = '#888') => cssColor(styles, name, fallback);
    ctx.fillStyle = color('--color-surface-secondary', '#111');
    ctx.fillRect(0, 0, size.width, size.height);

    const boxInk = color('--color-border-default', '#444');
    ctx.strokeStyle = boxInk;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const [x0, y0, x1, y1] of frame.back) {
      ctx.moveTo(x0!, y0!);
      ctx.lineTo(x1!, y1!);
    }
    ctx.stroke();

    // Height colours between two theme tokens (low → high), darkened by the light.
    const lo = rgb(color('--color-info', '#3b82f6')) ?? [59, 130, 246];
    const hi = rgb(color('--color-accent', '#e08a4a')) ?? [224, 138, 74];
    const edges = colorVars.map((v) => color(v, '#888'));
    for (const item of frame.paint) {
      if (item.kind === 'segment') {
        const g = item.segment;
        ctx.globalAlpha = 1;
        ctx.lineWidth = 2;
        ctx.lineCap = 'round';
        ctx.strokeStyle = g.tone !== undefined && !Number.isNaN(g.tone) ? fill(g.tone, g.map, 0, 1, lo, hi) : (edges[g.entry] ?? boxInk);
        ctx.beginPath();
        ctx.moveTo(g.pts[0], g.pts[1]);
        ctx.lineTo(g.pts[2], g.pts[3]);
        ctx.stroke();
        continue;
      }
      const q = item.quad;
      ctx.fillStyle = fill(q.tone, q.map, q.height, q.shade, lo, hi);
      ctx.strokeStyle = edges[q.entry] ?? boxInk;
      ctx.globalAlpha = 1;
      ctx.beginPath();
      const p = q.pts;
      ctx.moveTo(p[0], p[1]);
      ctx.lineTo(p[2], p[3]);
      ctx.lineTo(p[4], p[5]);
      ctx.lineTo(p[6], p[7]);
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = 0.35;
      ctx.lineWidth = 0.6;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.strokeStyle = boxInk;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const [x0, y0, x1, y1] of frame.front) {
      ctx.moveTo(x0!, y0!);
      ctx.lineTo(x1!, y1!);
    }
    ctx.stroke();

    ctx.fillStyle = color('--color-text-secondary', '#aaa');
    ctx.font = '11px ui-sans-serif, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const l of frame.labels) {
      ctx.textAlign = l.axis === 'z' ? 'right' : 'center';
      ctx.fillText(l.text, l.x, l.y);
    }
  }, [frame, size, colorVars, themeTick]);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      change(zoomView(viewRef.current, Math.pow(WHEEL_STEP, -e.deltaY)));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [change]);

  function local(e: PointerEvent<HTMLCanvasElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function onPointerMove(e: PointerEvent<HTMLCanvasElement>) {
    const p = local(e);
    const map = pointers.current;
    const prev = map.get(e.pointerId);
    if (!prev) {
      setHover(pick3D(frame, p.x, p.y));
      return;
    }
    if (map.size === 1) change(rotateView(viewRef.current, p.x - prev.x, p.y - prev.y));
    else if (map.size === 2) {
      const other = [...map.entries()].find(([id]) => id !== e.pointerId)![1];
      const before = Math.hypot(prev.x - other.x, prev.y - other.y);
      const after = Math.hypot(p.x - other.x, p.y - other.y);
      if (before > 0 && after > 0) change(zoomView(viewRef.current, after / before));
    }
    map.set(e.pointerId, p);
  }

  function onKeyDown(e: KeyboardEvent<HTMLCanvasElement>) {
    const turn: Record<string, [number, number]> = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, -10], ArrowDown: [0, 10] };
    const d = turn[e.key];
    if (d) {
      e.preventDefault();
      change(rotateView(viewRef.current, d[0], d[1]));
    } else if (e.key === '+' || e.key === '=') change(zoomView(viewRef.current, 1.25));
    else if (e.key === '-') change(zoomView(viewRef.current, 0.8));
  }

  return (
    <div className="relative">
      <canvas
        ref={canvasRef}
        tabIndex={0}
        aria-label="3D graph. Drag or arrow keys to turn, wheel, pinch or + and − to zoom."
        className="block w-full h-[30rem] rounded-md border border-border-default touch-none cursor-grab focus:outline-none focus:ring-1 focus:ring-accent/50"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture?.(e.pointerId);
          pointers.current.set(e.pointerId, local(e));
          setHover(null);
        }}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => pointers.current.delete(e.pointerId)}
        onPointerCancel={(e) => pointers.current.delete(e.pointerId)}
        onPointerLeave={(e) => {
          if (!pointers.current.has(e.pointerId)) setHover(null);
        }}
        onKeyDown={onKeyDown}
      />
      <p aria-live="polite" aria-label="Point" className="absolute left-2 top-2 font-mono text-xs text-text-secondary bg-surface-primary/70 rounded px-1">
        {hover ? `(${formatReal(hover.x, 5)}, ${formatReal(hover.y, 5)}, ${formatReal(hover.z, 5)})` : ''}
      </p>
    </div>
  );
}
