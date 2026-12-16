import { useMemo, useRef, useState, type RefObject } from 'react';
import { panStep, startPan, type PanTracker } from '../../state/graphPan.ts';
import { View, type LayoutChangeEvent } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Svg, { Circle, G, Line, Path, Rect, Text as SvgText } from 'react-native-svg';
import {
  dragWindow,
  formatReal,
  graphToPixel,
  isValidWindow,
  niceTicks,
  pinchWindow,
  pixelToGraph,
  segmentsToSvgPath,
  type PlotSegment,
  type PlotSize,
  type Fill,
  type PlotWindow,
  type StatPlotShapes,
} from '@forge/sdk';
import { useTheme } from '../../theme/useTheme.ts';

export interface GraphViewCurve {
  key: string;
  segments: PlotSegment[];
  color: string;
  /** An inequality's shaded region (M-40, AC-230). */
  fill?: Fill;
  /** A point entry's points (AC-232). */
  points?: { xs: readonly number[]; ys: readonly number[] };
  /** A strict inequality's edge. */
  dashed?: boolean;
  /** Slope-field marks (M-41, AC-237): thin and faint. */
  thin?: boolean;
}

export interface GraphViewPoint {
  x: number;
  y: number;
  color: string;
}

interface GraphViewProps {
  window: PlotWindow;
  /** Sampled for the current window by the caller (SDK sampleCurve). */
  curves: GraphViewCurve[];
  markers?: GraphViewPoint[];
  /** Data points from a regression (graph state scatter). */
  scatter?: { xs: readonly number[]; ys: readonly number[] } | null;
  /** A histogram or box plot (M-39, AC-198) as SDK statPlotShapes. */
  statShapes?: StatPlotShapes | null;
  /** When set, dragging moves the trace cursor along this curve instead of panning (AC-96). */
  trace?: { f: (x: number) => number; color: string } | null;
  traceX?: number | null;
  onTraceX?: (x: number) => void;
  onWindowChange: (w: PlotWindow) => void;
  /** The graph's height in dp (fix item 37: a fixed share of the screen, set by the caller). */
  height?: number;
  /** The page ScrollView around the graph: it waits while a drag or pinch is on the graph. */
  scrollRef?: RefObject<unknown>;
}

/**
 * The phone graph (M-31, AC-100): grid, axes, labels, curves, markers and the trace cursor as
 * SVG; one-finger drag pans, pinch zooms about the fingers. All sampling and the screen
 * maths are in @forge/sdk (plot.ts, plotView.ts), the same code the web canvas uses.
 */
export function GraphView({
  window: win,
  curves,
  markers = [],
  scatter = null,
  statShapes = null,
  trace = null,
  traceX = null,
  onTraceX,
  onWindowChange,
  height = 320,
  scrollRef,
}: GraphViewProps) {
  const t = useTheme();
  const [size, setSize] = useState<PlotSize>({ width: 360, height });
  const start = useRef<PlotWindow>(win);
  // The latest window, for gesture callbacks created before a re-render.
  const current = useRef(win);
  current.current = win;

  function onLayout(e: LayoutChangeEvent) {
    const { width, height: h } = e.nativeEvent.layout;
    if (width > 0 && h > 0 && (width !== size.width || h !== size.height)) setSize({ width, height: h });
  }

  const apply = (w: PlotWindow) => {
    if (isValidWindow(w)) onWindowChange(w);
  };

  const traceAt = (px: number) => {
    if (!onTraceX) return;
    const [x] = pixelToGraph(current.current, size, px, 0);
    onTraceX(x);
  };

  // Fix list 74: the drawing follows the finger at once (shift) and the window catches up a
  // few times a second, so a drag no longer lags behind the finger.
  const [shift, setShift] = useState({ x: 0, y: 0 });
  const tracker = useRef<PanTracker>(startPan(0));
  const pan = Gesture.Pan()
    .maxPointers(1)
    .minDistance(2)
    .runOnJS(true)
    .onStart((e) => {
      start.current = current.current;
      tracker.current = startPan(Date.now());
      if (trace) traceAt(e.x);
    })
    .onUpdate((e) => {
      if (trace) {
        traceAt(e.x);
        return;
      }
      const step = panStep(tracker.current, e.translationX, e.translationY, Date.now());
      if (step.commit) apply(dragWindow(start.current, size, e.translationX, e.translationY));
      setShift(step.shift);
    })
    .onEnd((e) => {
      if (!trace) apply(dragWindow(start.current, size, e.translationX, e.translationY));
    })
    .onFinalize(() => setShift({ x: 0, y: 0 }));
  const pinch = Gesture.Pinch()
    .runOnJS(true)
    .onStart(() => {
      start.current = current.current;
    })
    .onUpdate((e) => apply(pinchWindow(start.current, size, e.scale, e.focalX, e.focalY)));
  const tap = Gesture.Tap()
    .runOnJS(true)
    .onEnd((e) => {
      if (trace) traceAt(e.x);
    });
  if (scrollRef) {
    // Touches on the graph pan / pinch it; the page scrolls only outside the graph (fix item 37).
    const ref = scrollRef as Parameters<typeof pan.blocksExternalGesture>[0];
    pan.blocksExternalGesture(ref);
    pinch.blocksExternalGesture(ref);
  }
  const gesture = Gesture.Simultaneous(pinch, Gesture.Exclusive(pan, tap));

  const grid = useMemo(() => {
    const xs = niceTicks(win.xMin, win.xMax, Math.max(3, Math.round(size.width / 70))).ticks;
    const ys = niceTicks(win.yMin, win.yMax, Math.max(3, Math.round(size.height / 50))).ticks;
    return { xs, ys };
  }, [win, size]);

  const paths = useMemo(
    () =>
      curves.map((c) => ({
        key: c.key,
        d: segmentsToSvgPath(c.segments, win, size),
        color: c.color,
        dashed: c.dashed === true,
        thin: c.thin === true,
        // Shading as one path: polygons, then the grid rectangles (AC-230).
        fill: c.fill ? fillPath(c.fill, win, size) : '',
        points: c.points ? c.points.xs.map((x, i) => graphToPixel(win, size, x, c.points!.ys[i]!)) : [],
      })),
    [curves, win, size],
  );

  const px = (x: number, y: number) => graphToPixel(win, size, x, y);
  const [ox, oy] = px(0, 0);
  const axisX = Math.min(Math.max(ox, 0), size.width);
  const axisY = Math.min(Math.max(oy, 0), size.height);
  const traceY = trace && traceX !== null ? trace.f(traceX) : null;

  return (
    <GestureDetector gesture={gesture}>
      <View
        style={{ height, backgroundColor: t.surfaceSecondary, borderRadius: t.radMd, overflow: 'hidden' }}
        onLayout={onLayout}
        accessibilityLabel="Graph. Drag to move, pinch to zoom."
      >
        <Svg width={size.width} height={size.height}>
          <G transform={`translate(${shift.x} ${shift.y})`}>
          {grid.xs.map((x) => {
            const [gx] = px(x, 0);
            return <Line key={`gx${x}`} x1={gx} y1={0} x2={gx} y2={size.height} stroke={t.borderDefault} strokeWidth={0.5} />;
          })}
          {grid.ys.map((y) => {
            const [, gy] = px(0, y);
            return <Line key={`gy${y}`} x1={0} y1={gy} x2={size.width} y2={gy} stroke={t.borderDefault} strokeWidth={0.5} />;
          })}
          <Line x1={0} y1={axisY} x2={size.width} y2={axisY} stroke={t.textMuted} strokeWidth={1} />
          <Line x1={axisX} y1={0} x2={axisX} y2={size.height} stroke={t.textMuted} strokeWidth={1} />
          {grid.xs.map((x) => {
            if (x === 0) return null;
            const [gx] = px(x, 0);
            if (gx < 12 || gx > size.width - 12) return null;
            const ly = axisY > size.height - 16 ? axisY - 4 : axisY + 12;
            return (
              <SvgText key={`lx${x}`} x={gx} y={ly} fontSize={10} fill={t.textMuted} textAnchor="middle">
                {formatReal(x, 6)}
              </SvgText>
            );
          })}
          {grid.ys.map((y) => {
            if (y === 0) return null;
            const [, gy] = px(0, y);
            if (gy < 10 || gy > size.height - 6) return null;
            const right = axisX < 40;
            return (
              <SvgText key={`ly${y}`} x={right ? axisX + 4 : axisX - 4} y={gy + 3} fontSize={10} fill={t.textMuted} textAnchor={right ? 'start' : 'end'}>
                {formatReal(y, 6)}
              </SvgText>
            );
          })}
          {paths.map((p) => (p.fill ? <Path key={`f${p.key}`} d={p.fill} fill={p.color} fillOpacity={0.2} stroke="none" /> : null))}
          {paths.map((p) => (
            <Path
              key={p.key}
              d={p.d}
              stroke={p.color}
              strokeWidth={p.thin ? 1 : 2}
              {...(p.thin ? { strokeOpacity: 0.55 } : {})}
              fill="none"
              strokeLinejoin="round"
              strokeLinecap="round"
              {...(p.dashed ? { strokeDasharray: '6 4' } : {})}
            />
          ))}
          {paths.flatMap((p) => p.points.map(([x, y], i) => <Circle key={`p${p.key}:${i}`} cx={x} cy={y} r={4} fill={p.color} />))}
          {statShapes?.rects.map((r, i) => {
            const [x0, y0] = px(r.x0, r.y0);
            const [x1, y1] = px(r.x1, r.y1);
            return (
              <Rect
                key={`sr${i}`}
                x={Math.min(x0, x1)}
                y={Math.max(-10, Math.min(y0, y1))}
                width={Math.abs(x1 - x0)}
                height={Math.min(Math.abs(y1 - y0), size.height + 20)}
                fill={t.accent}
                fillOpacity={0.3}
                stroke={t.accent}
                strokeWidth={1.5}
              />
            );
          })}
          {statShapes?.lines.map((l, i) => {
            const [x0, y0] = px(l.x0, l.y0);
            const [x1, y1] = px(l.x1, l.y1);
            return <Line key={`sl${i}`} x1={x0} y1={y0} x2={x1} y2={y1} stroke={t.accent} strokeWidth={2} />;
          })}
          {statShapes?.points.map((q, i) => {
            const [qx, qy] = px(q.x, q.y);
            return <Circle key={`sp${i}`} cx={qx} cy={qy} r={4} stroke={t.accent} strokeWidth={2} fill="none" />;
          })}
          {scatter &&
            scatter.xs.map((x, i) => {
              const [sx, sy] = px(x, scatter.ys[i]!);
              return <Circle key={`s${i}`} cx={sx} cy={sy} r={3.5} stroke={t.textPrimary} strokeWidth={1.5} fill="none" />;
            })}
          {markers.map((m, i) => {
            const [mx, my] = px(m.x, m.y);
            return <Circle key={`m${i}`} cx={mx} cy={my} r={4.5} fill={m.color} stroke={t.surfaceSecondary} strokeWidth={1} />;
          })}
          {trace && traceX !== null && (
            <>
              <Line x1={px(traceX, 0)[0]} y1={0} x2={px(traceX, 0)[0]} y2={size.height} stroke={t.textMuted} strokeWidth={1} strokeDasharray="4 4" />
              {traceY !== null && Number.isFinite(traceY) && (
                <Circle cx={px(traceX, traceY)[0]} cy={px(traceX, traceY)[1]} r={5} fill={trace.color} />
              )}
            </>
          )}
          </G>
        </Svg>
      </View>
    </GestureDetector>
  );
}

/** SVG path for a fill: each polygon and each rectangle as a closed subpath, pixels clamped. */
function fillPath(fill: Fill, win: PlotWindow, size: PlotSize): string {
  const clamp = (v: number, hi: number) => Math.max(-50, Math.min(hi + 50, v));
  const pt = (x: number, y: number) => {
    const [a, b] = graphToPixel(win, size, x, y);
    return `${clamp(a, size.width).toFixed(1)} ${clamp(b, size.height).toFixed(1)}`;
  };
  const parts: string[] = [];
  for (const poly of fill.polygons) {
    let d = '';
    for (let i = 0; i < poly.length; i += 2) d += `${i === 0 ? 'M' : 'L'}${pt(poly[i]!, poly[i + 1]!)}`;
    parts.push(`${d}Z`);
  }
  for (const r of fill.rects) parts.push(`M${pt(r.x0, r.y0)}L${pt(r.x1, r.y0)}L${pt(r.x1, r.y1)}L${pt(r.x0, r.y1)}Z`);
  return parts.join('');
}
