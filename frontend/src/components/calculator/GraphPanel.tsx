import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CALC_STORAGE_KEY,
  createGraph3D,
  createGraph4D,
  DEFAULT_PLOT_WINDOW,
  GRAPH_STORAGE_KEY,
  areaUnder,
  clearScatter,
  clearStatPlot,
  statPlotShapes,
  compileGraph,
  entryExtras,
  setSequenceRange,
  setSlider,
  syncSliders,
  SLIDER_SPEEDS,
  defaultParamRange,
  evaluateMath,
  findExtrema,
  findIntersections,
  findZeros,
  formatReal,
  functionTable,
  graphEntryLabel,
  isValidWindow,
  parseGraph,
  parseScientific,
  sampleCurve,
  serializeGraph,
  slopeAt,
  zoomWindow,
  type CompiledCurve,
  type GraphKind,
  type GraphState,
  type MathSession,
  type PlotWindow,
} from '@forge/sdk';
import { Graph3DPanel } from './Graph3DPanel.tsx';
import { Graph4DPanel } from './Graph4DPanel.tsx';
import { useSliderAnimation } from './useSliderAnimation.ts';
import { Card } from '../ui/Card.tsx';
import { Button } from '../ui/Button.tsx';
import { GraphCanvas, type GraphCurve, type GraphMarker, type GraphShade } from './GraphCanvas.tsx';

/** Curve colours: six theme tokens, one per slot (AC-93). */
export const CURVE_COLOR_VARS = [
  '--color-accent',
  '--color-info',
  '--color-success',
  '--color-warning',
  '--color-error',
  '--color-accent-secondary',
] as const;

const KINDS: { kind: GraphKind; label: string }[] = [
  { kind: 'function', label: 'y = f(x)' },
  { kind: 'parametric', label: 'Parametric' },
  { kind: 'polar', label: 'Polar' },
  { kind: '3d', label: '3D' },
  { kind: '4d', label: '4D' },
];

type Tool = 'zero' | 'min' | 'max' | 'intersect' | 'value' | 'slope' | 'area';
const TOOLS: { tool: Tool; label: string }[] = [
  { tool: 'zero', label: 'Zeros' },
  { tool: 'min', label: 'Minimum' },
  { tool: 'max', label: 'Maximum' },
  { tool: 'intersect', label: 'Intersection' },
  { tool: 'value', label: 'Value at x' },
  { tool: 'slope', label: 'Slope at x' },
  { tool: 'area', label: 'Area from a to b' },
];

const fieldClass =
  'w-full min-w-0 bg-surface-tertiary border border-border-default rounded-md px-2 py-1 font-mono text-sm text-text-primary focus:outline-none focus:border-border-focus';

function load<T>(key: string, parse: (raw: string | null) => T): T {
  try {
    return parse(localStorage.getItem(key));
  } catch {
    return parse(null);
  }
}

/** A number field may hold an expression: "-2pi", "1e3", "a/2". */
function readNumber(text: string, session: MathSession): number | null {
  const r = evaluateMath(text, { session });
  return r.ok && typeof r.value === 'number' && Number.isFinite(r.value) ? r.value : null;
}

const fmt = (v: number) => (Number.isFinite(v) ? formatReal(v, 8) : 'undefined');
/** The graph's usual height over width, so slope-field marks come out about one length. */
const FIELD_ASPECT = 420 / 640;

interface AnalyseResult {
  lines: string[];
  markers: GraphMarker[];
  shade: GraphShade | null;
}

/**
 * Graph mode (F-23): up to 6 functions, parametric and polar kinds, window form, pan / zoom /
 * trace on the canvas, analyse tools and a table view. Uses the scientific session, so a
 * variable or f(x) defined there can be graphed.
 */
export function GraphPanel() {
  const [session] = useState<MathSession>(() => load(CALC_STORAGE_KEY, parseScientific).session);
  // Sliders follow the free names in the entries (M-40, AC-231): synced on load and on edits.
  const [graph, setGraph] = useState<GraphState>(() => syncSliders(load(GRAPH_STORAGE_KEY, parseGraph), session));
  const [winText, setWinText] = useState(() => windowText(graph.window));
  const [traceOn, setTraceOn] = useState(false);
  const [traceIndex, setTraceIndex] = useState(0);
  const [showTable, setShowTable] = useState(false);
  const [tableStart, setTableStart] = useState('0');
  const [tableStep, setTableStep] = useState('1');
  const [tool, setTool] = useState<Tool>('zero');
  const [toolA, setToolA] = useState(0);
  const [toolB, setToolB] = useState(1);
  const [toolX, setToolX] = useState('0');
  const [toolX2, setToolX2] = useState('1');
  const [result, setResult] = useState<AnalyseResult | null>(null);
  const animation = useSliderAnimation(graph.sliders, setGraph);

  useEffect(() => {
    try {
      localStorage.setItem(GRAPH_STORAGE_KEY, serializeGraph(graph));
    } catch {
      // storage blocked: the graph still works for this visit
    }
  }, [graph]);

  const { kind, entries, window: win, tMin, tMax, sliders, seqRange } = graph;
  const compiled = useMemo(
    () =>
      compileGraph(
        { kind, entries, window: DEFAULT_PLOT_WINDOW, tMin: 0, tMax: 1, ...(sliders ? { sliders } : {}), ...(seqRange ? { seqRange } : {}) },
        session,
      ),
    [kind, entries, session, sliders, seqRange],
  );
  const drawable = compiled.filter((c) => c.f && entries[c.index]!.visible);

  // Re-sample only when the window, the range or the curves change.
  const extras = useMemo(() => {
    const g: GraphState = { kind, entries, window: win, tMin, tMax, ...(sliders ? { sliders } : {}) };
    return compiled
      .filter((c) => (c.f || c.shape) && entries[c.index]!.visible)
      .map((c) => ({ c, extra: entryExtras(g, c, 1000, session, FIELD_ASPECT), segments: sampleCurve(g, c, 1000, session) }));
  }, [kind, entries, win, tMin, tMax, sliders, compiled, session]);
  const curves: GraphCurve[] = useMemo(
    () =>
      extras.flatMap(({ c, extra, segments }) => {
        const colorVar = CURVE_COLOR_VARS[c.index]!;
        const out: GraphCurve[] = [
          {
            key: String(c.index),
            segments,
            colorVar,
            ...(extra.fill ? { fill: extra.fill } : {}),
            ...(extra.points ? { points: extra.points } : {}),
            dashed: extra.dashed,
          },
        ];
        // A slope field's marks (AC-237).
        if (extra.field) out.push({ key: `s${c.index}`, segments: extra.field, colorVar, thin: true });
        // f′ dashed and the tangent line in the entry's colour (AC-253).
        if (extra.derivative) out.push({ key: `d${c.index}`, segments: extra.derivative, colorVar, dashed: true });
        if (extra.tangent) out.push({ key: `t${c.index}`, segments: [extra.tangent.line], colorVar });
        return out;
      }),
    [extras],
  );
  const tangentMarkers = extras.flatMap(({ c, extra }) =>
    extra.tangent
      ? [{ x: extra.tangent.x, y: extra.tangent.y, label: `slope ${formatReal(extra.tangent.slope, 6)}`, colorVar: CURVE_COLOR_VARS[c.index]! }]
      : [],
  );
  const sequences = extras.filter((e) => e.extra.sequence).map((e) => ({ index: e.c.index, terms: e.extra.sequence! }));

  const scatter = graph.scatter;
  const points = useMemo(() => (scatter ? { ...scatter, colorVar: '--color-text-primary' } : null), [scatter]);
  const statPlot = graph.statPlot;
  const statShapes = useMemo(() => (statPlot ? statPlotShapes(statPlot) : null), [statPlot]);

  const setWindow = useCallback((w: PlotWindow) => {
    if (!isValidWindow(w)) return;
    setGraph((g) => ({ ...g, window: w }));
    setWinText(windowText(w));
  }, []);

  function setEntry(index: number, patch: Partial<GraphState['entries'][number]>) {
    setGraph((g) => syncSliders({ ...g, entries: g.entries.map((e, k) => (k === index ? { ...e, ...patch } : e)) }, session));
    setResult(null);
  }

  function setKind(kind: GraphKind) {
    if (kind === graph.kind) return;
    setGraph((g) =>
      syncSliders(
        {
          ...g,
          kind,
          ...(kind === 'parametric' || kind === 'polar' ? defaultParamRange(session) : {}),
          ...(kind === '3d' && !g.space ? { space: createGraph3D() } : {}),
          ...(kind === '4d' && !g.hyper ? { hyper: createGraph4D() } : {}),
        },
        session,
      ),
    );
    setResult(null);
    setTraceOn(false);
  }

  function applyWindow() {
    const w = {
      xMin: readNumber(winText.xMin, session) ?? NaN,
      xMax: readNumber(winText.xMax, session) ?? NaN,
      yMin: readNumber(winText.yMin, session) ?? NaN,
      yMax: readNumber(winText.yMax, session) ?? NaN,
    };
    if (isValidWindow(w)) setWindow(w);
  }

  const fnCurves = graph.kind === 'function' ? drawable : [];
  const curveName = (c: CompiledCurve) => `y${c.index + 1}`;
  const byIndex = (i: number) => fnCurves.find((c) => c.index === i) ?? fnCurves[0];

  function analyse() {
    const c = byIndex(toolA);
    if (!c?.f) return;
    const f = c.f;
    const { xMin, xMax } = graph.window;
    const name = curveName(c);
    const color = CURVE_COLOR_VARS[c.index]!;
    const pts = (list: { x: number; y: number }[], what: string): AnalyseResult => ({
      lines: list.length ? list.map((p) => `${what}: x = ${fmt(p.x)}, y = ${fmt(p.y)}`) : [`No ${what.toLowerCase()} in view`],
      markers: list.map((p) => ({ x: p.x, y: p.y, label: `(${formatReal(p.x, 5)}, ${formatReal(p.y, 5)})`, colorVar: color })),
      shade: null,
    });
    if (tool === 'zero') setResult(pts(findZeros(f, xMin, xMax), `${name} zero`));
    else if (tool === 'min') setResult(pts(findExtrema(f, xMin, xMax, 'min'), `${name} minimum`));
    else if (tool === 'max') setResult(pts(findExtrema(f, xMin, xMax, 'max'), `${name} maximum`));
    else if (tool === 'intersect') {
      const g = byIndex(toolB);
      if (!g?.f || g.index === c.index) {
        setResult({ lines: ['Pick two different curves'], markers: [], shade: null });
        return;
      }
      setResult(pts(findIntersections(f, g.f, xMin, xMax), `${name} meets ${curveName(g)}`));
    } else {
      const x = readNumber(toolX, session);
      if (x === null) {
        setResult({ lines: ['Type a number for x'], markers: [], shade: null });
        return;
      }
      if (tool === 'value') setResult(pts([{ x, y: f(x) }].filter((p) => Number.isFinite(p.y)), `${name} value`));
      else if (tool === 'slope') {
        const s = slopeAt(f, x);
        setResult({
          lines: [`${name} slope at x = ${fmt(x)}: ${fmt(s)}`],
          markers: Number.isFinite(f(x)) ? [{ x, y: f(x), label: `slope ${formatReal(s, 5)}`, colorVar: color }] : [],
          shade: null,
        });
      } else {
        const b = readNumber(toolX2, session);
        if (b === null) {
          setResult({ lines: ['Type a number for b'], markers: [], shade: null });
          return;
        }
        const area = areaUnder(f, x, b);
        setResult({
          lines: [`${name} area from ${fmt(x)} to ${fmt(b)}: ${Number.isFinite(area) ? fmt(area) : 'undefined (not finite there)'}`],
          markers: [],
          shade: Number.isFinite(area) ? { f, a: Math.min(x, b), b: Math.max(x, b), colorVar: color } : null,
        });
      }
    }
  }

  const traceCurve = traceOn ? byIndex(traceIndex) : undefined;
  const trace =
    traceCurve?.f ? { f: traceCurve.f, colorVar: CURVE_COLOR_VARS[traceCurve.index]!, name: curveName(traceCurve) } : null;

  const tableStartN = readNumber(tableStart, session);
  const tableStepN = readNumber(tableStep, session);
  const table =
    showTable && graph.kind === 'function' && tableStartN !== null && tableStepN !== null && tableStepN !== 0
      ? functionTable(fnCurves.map((c) => c.f!), tableStartN, tableStepN, 20)
      : null;

  const curveSelect = (value: number, onChange: (v: number) => void, label: string, inline = false) => (
    <select
      aria-label={label}
      className={inline ? `${fieldClass} !w-auto` : fieldClass}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
    >
      {fnCurves.map((c) => (
        <option key={c.index} value={c.index}>
          {curveName(c)}
        </option>
      ))}
    </select>
  );

  const kindGroup = (
    <div role="group" aria-label="Graph kind" className="flex flex-wrap gap-1 mb-3">
          {KINDS.map((k) => (
            <Button
              key={k.kind}
              type="button"
              className="px-2 py-1 text-sm whitespace-nowrap"
              variant={graph.kind === k.kind ? 'primary' : 'secondary'}
              aria-pressed={graph.kind === k.kind}
              onClick={() => setKind(k.kind)}
            >
              {k.label}
            </Button>
          ))}
        </div>
  );
  const sliderList = sliders && sliders.length > 0 && (
        <div className="mt-3">
        <ul className="space-y-2" aria-label="Sliders">
          {sliders.map((sl) => (
            <li key={sl.name} className="grid grid-cols-[2rem_3rem_minmax(0,1fr)_4.5rem] items-center gap-2">
              <Button
                type="button"
                variant={animation.isPlaying(sl.name) ? 'primary' : 'secondary'}
                className="!px-0 py-0.5 text-sm"
                aria-label={`${animation.isPlaying(sl.name) ? 'Pause' : 'Play'} ${sl.name}`}
                aria-pressed={animation.isPlaying(sl.name)}
                onClick={() => animation.toggle(sl.name)}
              >
                {animation.isPlaying(sl.name) ? '❚❚' : '▶'}
              </Button>
              <span className="font-mono text-sm text-text-secondary">{sl.name} =</span>
              <input
                type="range"
                aria-label={`Slider ${sl.name}`}
                min={sl.min}
                max={sl.max}
                step={sl.step}
                value={sl.value}
                className="w-full accent-accent"
                onChange={(ev) => setGraph((g) => setSlider(g, sl.name, { value: Number(ev.target.value) }))}
              />
              <span className="font-mono text-sm text-text-primary tabular-nums">{formatReal(sl.value, 6)}</span>
              <SliderBounds name={sl.name} min={sl.min} max={sl.max} step={sl.step} onChange={(patch) => setGraph((g) => setSlider(g, sl.name, patch))} />
            </li>
          ))}
        </ul>
        <label className="mt-2 flex items-center gap-2 text-xs text-text-secondary">
          Play speed
          <select
            aria-label="Play speed"
            className={`${fieldClass} !w-auto !py-0.5 text-xs`}
            value={animation.speed}
            onChange={(e) => animation.setSpeed(Number(e.target.value))}
          >
            {SLIDER_SPEEDS.map((v) => (
              <option key={v} value={v}>
                {v}×
              </option>
            ))}
          </select>
          <span className="text-text-muted">▶ sweeps a slider min → max and back</span>
        </label>
        </div>
      );
  if (graph.kind === '4d') {
    return <Graph4DPanel graph={graph} session={session} setGraph={setGraph} kindGroup={kindGroup} sliderList={sliderList} />;
  }
  if (graph.kind === '3d') {
    return <Graph3DPanel graph={graph} session={session} setGraph={setGraph} kindGroup={kindGroup} sliderList={sliderList} />;
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[22rem_minmax(0,1fr)]">
      <div className="space-y-4">
        <Card>
          {kindGroup}
          <ul className="space-y-2" aria-label="Functions">
            {graph.entries.map((e, k) => {
              const err = compiled.find((c) => c.index === k)?.error;
              return (
                <li key={k}>
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      aria-label={`Show ${graphEntryLabel(graph.kind, k)}`}
                      checked={e.visible}
                      onChange={(ev) => setEntry(k, { visible: ev.target.checked })}
                      style={{ accentColor: `var(${CURVE_COLOR_VARS[k]})` }}
                    />
                    <span
                      aria-hidden="true"
                      className="inline-block w-3 h-3 rounded-full shrink-0"
                      style={{ backgroundColor: `var(${CURVE_COLOR_VARS[k]})` }}
                    />
                    <label className="font-mono text-sm text-text-secondary w-16 shrink-0" htmlFor={`g${k}x`}>
                      {graphEntryLabel(graph.kind, k)}
                    </label>
                    <input
                      id={`g${k}x`}
                      className={fieldClass}
                      value={e.text}
                      spellCheck={false}
                      autoComplete="off"
                      onChange={(ev) => setEntry(k, { text: ev.target.value })}
                    />
                  </div>
                  {graph.kind === 'parametric' && (
                    <div className="flex items-center gap-2 mt-1 pl-10">
                      <label className="font-mono text-sm text-text-secondary w-16 shrink-0" htmlFor={`g${k}y`}>
                        {graphEntryLabel(graph.kind, k, 'y')}
                      </label>
                      <input
                        id={`g${k}y`}
                        className={fieldClass}
                        value={e.textY}
                        spellCheck={false}
                        autoComplete="off"
                        onChange={(ev) => setEntry(k, { textY: ev.target.value })}
                      />
                    </div>
                  )}
                  {err && <p className="text-xs text-error mt-0.5 pl-10">{err.message}</p>}
                  {graph.kind === 'function' && compiled.find((c) => c.index === k)?.shape?.kind === 'function' && (
                    <div className="flex items-center gap-2 mt-1 pl-10 text-xs text-text-secondary">
                      <label className="flex items-center gap-1">
                        <input
                          type="checkbox"
                          aria-label={`Derivative of y${k + 1}`}
                          checked={e.derivative === true}
                          onChange={(ev) => setEntry(k, ev.target.checked ? { derivative: true } : { derivative: undefined })}
                        />
                        f′
                      </label>
                      <label className="flex items-center gap-1 min-w-0 whitespace-nowrap">
                        tangent at x =
                        <input
                          aria-label={`Tangent x for y${k + 1}`}
                          className={`${fieldClass} !py-0.5 text-xs w-20`}
                          value={e.tangentAt ?? ''}
                          spellCheck={false}
                          placeholder="none"
                          onChange={(ev) => setEntry(k, ev.target.value === '' ? { tangentAt: undefined } : { tangentAt: ev.target.value })}
                        />
                      </label>
                      {(() => {
                        const te = extras.find((x) => x.c.index === k)?.extra.tangentError;
                        return te ? <span className="text-error">{te}</span> : null;
                      })()}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {sequences.length > 0 && (
            <div className="mt-3 flex items-center gap-2 text-xs text-text-secondary whitespace-nowrap">
              n from
              <input
                aria-label="Sequence n from"
                className={`${fieldClass} !py-0.5 text-xs w-16`}
                defaultValue={String(seqRange?.nMin ?? 1)}
                onBlur={(ev) => setGraph((g) => setSequenceRange(g, Number(ev.target.value), g.seqRange?.nMax ?? 20))}
              />
              to
              <input
                aria-label="Sequence n to"
                className={`${fieldClass} !py-0.5 text-xs w-16`}
                defaultValue={String(seqRange?.nMax ?? 20)}
                onBlur={(ev) => setGraph((g) => setSequenceRange(g, g.seqRange?.nMin ?? 1, Number(ev.target.value)))}
              />
            </div>
          )}
          {sliderList}
          {graph.kind !== 'function' && (
            <ParamRange key={`${graph.kind}:${graph.tMin}:${graph.tMax}`} graph={graph} session={session} onChange={(tMin, tMax) => setGraph((g) => ({ ...g, tMin, tMax }))} />
          )}
        </Card>

        <Card>
          <form
            aria-label="Window"
            className="grid grid-cols-2 gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              applyWindow();
            }}
          >
            {(['xMin', 'xMax', 'yMin', 'yMax'] as const).map((k) => (
              <label key={k} className="text-xs text-text-secondary">
                {k}
                <input
                  aria-label={k}
                  className={fieldClass}
                  value={winText[k]}
                  onChange={(e) => setWinText((t) => ({ ...t, [k]: e.target.value }))}
                />
              </label>
            ))}
            <Button type="submit" variant="secondary" className="col-span-2 py-1 text-sm">
              Apply window
            </Button>
          </form>
        </Card>
      </div>

      <div className="space-y-4 min-w-0">
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" aria-label="Zoom in" onClick={() => setWindow(zoomWindow(graph.window, 0.5))}>
            +
          </Button>
          <Button type="button" variant="secondary" aria-label="Zoom out" onClick={() => setWindow(zoomWindow(graph.window, 2))}>
            −
          </Button>
          <Button type="button" variant="secondary" onClick={() => setWindow({ ...DEFAULT_PLOT_WINDOW })}>
            Reset
          </Button>
          {graph.scatter && (
            <Button type="button" variant="secondary" onClick={() => setGraph(clearScatter)}>
              Clear points
            </Button>
          )}
          {graph.statPlot && (
            <Button type="button" variant="secondary" onClick={() => setGraph(clearStatPlot)}>
              Clear {graph.statPlot.kind === 'box' ? 'box plot' : 'histogram'}
            </Button>
          )}
          {graph.kind === 'function' && (
            <>
              <Button
                type="button"
                variant={traceOn ? 'primary' : 'secondary'}
                aria-pressed={traceOn}
                onClick={() => setTraceOn((t) => !t)}
              >
                Trace
              </Button>
              {traceOn && fnCurves.length > 1 && curveSelect(traceCurve?.index ?? 0, setTraceIndex, 'Trace curve', true)}
              <Button
                type="button"
                variant={showTable ? 'primary' : 'secondary'}
                aria-pressed={showTable}
                onClick={() => setShowTable((t) => !t)}
              >
                Table
              </Button>
            </>
          )}
        </div>

        <GraphCanvas
          window={graph.window}
          curves={curves}
          points={points}
          statShapes={statShapes}
          markers={[...(result?.markers ?? []), ...tangentMarkers]}
          shade={result?.shade ?? null}
          trace={trace}
          onWindowChange={setWindow}
        />

        {graph.kind === 'function' && fnCurves.length > 0 && (
          <Card>
            <div className="flex flex-wrap items-end gap-2">
              <label className="text-xs text-text-secondary">
                Analyse
                <select aria-label="Analyse tool" className={fieldClass} value={tool} onChange={(e) => setTool(e.target.value as Tool)}>
                  {TOOLS.map((t) => (
                    <option key={t.tool} value={t.tool}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-text-secondary">
                Curve
                {curveSelect(byIndex(toolA)?.index ?? 0, setToolA, 'Curve')}
              </label>
              {tool === 'intersect' && (
                <label className="text-xs text-text-secondary">
                  With
                  {curveSelect(byIndex(toolB)?.index ?? 0, setToolB, 'Second curve')}
                </label>
              )}
              {(tool === 'value' || tool === 'slope' || tool === 'area') && (
                <label className="text-xs text-text-secondary w-24">
                  {tool === 'area' ? 'a' : 'x'}
                  <input aria-label={tool === 'area' ? 'a' : 'x'} className={fieldClass} value={toolX} onChange={(e) => setToolX(e.target.value)} />
                </label>
              )}
              {tool === 'area' && (
                <label className="text-xs text-text-secondary w-24">
                  b
                  <input aria-label="b" className={fieldClass} value={toolX2} onChange={(e) => setToolX2(e.target.value)} />
                </label>
              )}
              <Button type="button" onClick={analyse}>
                Find
              </Button>
            </div>
            {result && (
              <ul aria-label="Results" className="mt-3 space-y-1 font-mono text-sm text-text-primary">
                {result.lines.map((l, i) => (
                  <li key={i}>{l}</li>
                ))}
              </ul>
            )}
          </Card>
        )}

        {showTable && graph.kind === 'function' && (
          <Card>
            <div className="flex gap-2 mb-2">
              <label className="text-xs text-text-secondary w-28">
                Start
                <input aria-label="Table start" className={fieldClass} value={tableStart} onChange={(e) => setTableStart(e.target.value)} />
              </label>
              <label className="text-xs text-text-secondary w-28">
                Step
                <input aria-label="Table step" className={fieldClass} value={tableStep} onChange={(e) => setTableStep(e.target.value)} />
              </label>
            </div>
            {table ? (
              <div className="max-h-80 overflow-auto">
                <table aria-label="Table" className="w-full text-sm font-mono tabular-nums">
                  <thead>
                    <tr className="text-text-secondary text-left">
                      <th className="pr-4 font-normal">x</th>
                      {fnCurves.map((c) => (
                        <th key={c.index} className="pr-4 font-normal" style={{ color: `var(${CURVE_COLOR_VARS[c.index]})` }}>
                          {curveName(c)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="text-text-primary">
                    {table.map((row) => (
                      <tr key={row.x} className="border-t border-border-subtle">
                        <td className="pr-4">{formatReal(row.x)}</td>
                        {row.ys.map((y, k) => (
                          <td key={k} className="pr-4">
                            {fmt(y)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-text-muted">Type a start and a step that is not 0.</p>
            )}
            {sequences.length > 0 && (
              <div className="max-h-80 overflow-auto mt-3">
                <table aria-label="Sequence terms" className="w-full text-sm font-mono tabular-nums">
                  <thead>
                    <tr className="text-text-secondary text-left">
                      <th className="pr-4 font-normal">n</th>
                      {sequences.map((q) => (
                        <th key={q.index} className="pr-4 font-normal" style={{ color: `var(${CURVE_COLOR_VARS[q.index]})` }}>
                          {q.terms.name}(n)
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="text-text-primary">
                    {sequences[0]!.terms.ns.map((n, r) => (
                      <tr key={n} className="border-t border-border-subtle">
                        <td className="pr-4">{n}</td>
                        {sequences.map((q) => (
                          <td key={q.index} className="pr-4">
                            {fmt(q.terms.values[r] ?? NaN)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        )}
      </div>
    </div>
  );
}

function windowText(w: PlotWindow): Record<keyof PlotWindow, string> {
  return {
    xMin: formatReal(w.xMin, 8),
    xMax: formatReal(w.xMax, 8),
    yMin: formatReal(w.yMin, 8),
    yMax: formatReal(w.yMax, 8),
  };
}

function ParamRange({
  graph,
  session,
  onChange,
}: {
  graph: GraphState;
  session: MathSession;
  onChange: (tMin: number, tMax: number) => void;
}) {
  const v = graph.kind === 'polar' ? 'θ' : 't';
  // Remounted (by key) when the range changes elsewhere, so the fields start from it.
  const [lo, setLo] = useState(formatReal(graph.tMin, 8));
  const [hi, setHi] = useState(formatReal(graph.tMax, 8));
  function apply() {
    const a = readNumber(lo, session);
    const b = readNumber(hi, session);
    if (a !== null && b !== null && b > a) onChange(a, b);
  }
  return (
    <form
      aria-label="Parameter range"
      className="flex items-end gap-2 mt-3"
      onSubmit={(e) => {
        e.preventDefault();
        apply();
      }}
    >
      <label className="text-xs text-text-secondary">
        {v} min
        <input aria-label={`${v} min`} className={fieldClass} value={lo} onChange={(e) => setLo(e.target.value)} />
      </label>
      <label className="text-xs text-text-secondary">
        {v} max
        <input aria-label={`${v} max`} className={fieldClass} value={hi} onChange={(e) => setHi(e.target.value)} />
      </label>
      <Button type="submit" variant="secondary" className="py-1 text-sm">
        Apply
      </Button>
    </form>
  );
}

/** Min, max and step of one slider; applied when a field holds a number. */
function SliderBounds({
  name,
  min,
  max,
  step,
  onChange,
}: {
  name: string;
  min: number;
  max: number;
  step: number;
  onChange: (patch: { min?: number; max?: number; step?: number }) => void;
}) {
  const field = (label: string, value: number, key: 'min' | 'max' | 'step') => (
    <label className="text-xs text-text-secondary flex items-center gap-1">
      {label}
      <input
        aria-label={`${name} ${label}`}
        className={`${fieldClass} !py-0.5 !px-1 text-xs`}
        defaultValue={formatReal(value, 6)}
        onBlur={(ev) => {
          const v = Number(ev.target.value);
          if (Number.isFinite(v)) onChange({ [key]: v });
          else ev.target.value = formatReal(value, 6);
        }}
      />
    </label>
  );
  return (
    <div className="col-span-4 grid grid-cols-3 gap-2 pl-[5.5rem]">
      {field('min', min, 'min')}
      {field('max', max, 'max')}
      {field('step', step, 'step')}
    </div>
  );
}
