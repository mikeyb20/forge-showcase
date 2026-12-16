import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  applyGallery4D,
  autoTurn,
  compile4D,
  createGraph4D,
  DEFAULT_ROTATION4D,
  DEFAULT_VIEW3D,
  formatReal,
  graphSession,
  GRAPH4D_GALLERY,
  meshes4D,
  PROJECTIONS_4D,
  range4D,
  syncSliders,
  zoomView,
  type Graph4DState,
  type GraphState,
  type MathSession,
  type ParamRange3D,
  type Projection4D,
  type Rotation4D,
  type View3D,
} from '@forge/sdk';
import { Card } from '../ui/Card.tsx';
import { Button } from '../ui/Button.tsx';
import { Graph3DCanvas } from './Graph3DCanvas.tsx';
import { ColorKey, COLOR_VARS, fieldClass, RangeForm } from './Graph3DPanel.tsx';

/** Mesh cells across, as in 3D. */
const MESH_CELLS = 40;

const PLACEHOLDERS = ['tesseract', '(cos(u), sin(u), cos(v), sin(v))', '(cos(t), sin(t), cos(3t), sin(3t))'];

/** The three turns that 3D can't show; xy, xz and yz are what dragging the view does. */
const W_PLANES = ['xw', 'yw', 'zw'] as const;

const PROJECTION_LABEL: Record<Projection4D, string> = { perspective: 'Perspective', flat: 'Flat', stereographic: 'Stereographic' };

const raf = (cb: FrameRequestCallback): number =>
  typeof globalThis.requestAnimationFrame === 'function' ? globalThis.requestAnimationFrame(cb) : (setTimeout(() => cb(performance.now()), 16) as unknown as number);
const caf = (id: number): void => {
  if (typeof globalThis.cancelAnimationFrame === 'function') globalThis.cancelAnimationFrame(id);
  else clearTimeout(id);
};

/**
 * The 4D kind of graph mode (fix list 23, step 5b): up to three 4D entries ((x, y, z, w) in u, v
 * or t, `tesseract`, `calabiyau(n)`), turns in the xw, yw and zw planes with auto-turn, a
 * projection switch, colour by w and a gallery. The 3D view (drag, zoom) works as in 3D.
 * Web only, like 3D: the phone keeps these entries without drawing them.
 */
export function Graph4DPanel({
  graph,
  session,
  setGraph,
  kindGroup,
  sliderList,
}: {
  graph: GraphState;
  session: MathSession;
  setGraph: (update: (g: GraphState) => GraphState) => void;
  kindGroup: ReactNode;
  sliderList: ReactNode;
}) {
  const hyper = graph.hyper ?? createGraph4D();
  const live = useMemo(() => graphSession(graph, session), [graph, session]);
  const compiled = useMemo(() => hyper.entries.map((e) => (e.text.trim() === '' ? null : compile4D(e.text, live))), [hyper.entries, live]);
  const meshes = useMemo(
    () => compiled.flatMap((c, k) => (c && c.ok && hyper.entries[k]!.visible ? meshes4D(c.value, hyper, k, MESH_CELLS) : [])),
    [compiled, hyper],
  );
  const range = useMemo(() => range4D(hyper), [hyper]);
  const [hint, setHint] = useState<string | null>(null);
  const [spinning, setSpinning] = useState(false);

  const setHyper = useCallback(
    (patch: Partial<Graph4DState> | ((h: Graph4DState) => Partial<Graph4DState>), sync = false) =>
      setGraph((g) => {
        const cur = g.hyper ?? createGraph4D();
        const next = { ...g, hyper: { ...cur, ...(typeof patch === 'function' ? patch(cur) : patch) } };
        return sync ? syncSliders(next, session) : next;
      }),
    [setGraph, session],
  );
  const setView = useCallback((view: View3D) => setHyper({ view }), [setHyper]);
  const setTurn = (plane: keyof Rotation4D, deg: number) => setHyper((h) => ({ rotation: { ...h.rotation, [plane]: deg } }));

  // Auto-turn: one step per animation frame; hiding the tab stops it.
  useEffect(() => {
    if (!spinning) return;
    let last: number | null = null;
    let id = 0;
    const tick = (now: number) => {
      const dt = last === null ? 0 : now - last;
      last = now;
      if (dt > 0) setHyper((h) => ({ rotation: autoTurn(h.rotation, dt) }));
      id = raf(tick);
    };
    id = raf(tick);
    return () => caf(id);
  }, [spinning, setHyper]);
  useEffect(() => {
    const onVis = () => {
      if (document.hidden) setSpinning(false);
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  return (
    <div className="grid gap-4 lg:grid-cols-[22rem_minmax(0,1fr)]">
      <div className="space-y-4">
        <Card>
          {kindGroup}
          <label className="mb-2 flex items-center gap-2 text-xs text-text-secondary">
            Gallery
            <select
              aria-label="4D gallery"
              className={`${fieldClass} text-xs`}
              value=""
              onChange={(ev) => {
                const item = GRAPH4D_GALLERY[Number(ev.target.value)];
                if (!item) return;
                setHyper((h) => applyGallery4D(h, item), true);
                setHint(item.hint);
              }}
            >
              <option value="">Pick a 4D shape…</option>
              {GRAPH4D_GALLERY.map((g, i) => (
                <option key={g.name} value={i}>
                  {g.name}
                </option>
              ))}
            </select>
          </label>
          {hint && <p className="mb-2 text-xs text-text-muted">{hint}</p>}
          <ul className="space-y-2" aria-label="4D entries">
            {hyper.entries.map((e, k) => {
              const c = compiled[k];
              return (
                <li key={k}>
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      aria-label={`Show 4D entry ${k + 1}`}
                      checked={e.visible}
                      onChange={(ev) => setHyper((h) => ({ entries: h.entries.map((x, j) => (j === k ? { ...x, visible: ev.target.checked } : x)) }))}
                      style={{ accentColor: `var(${COLOR_VARS[k]})` }}
                    />
                    <span aria-hidden="true" className="inline-block w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: `var(${COLOR_VARS[k]})` }} />
                    <label className="font-mono text-sm text-text-secondary w-8 shrink-0" htmlFor={`g4d${k}`}>
                      {k + 1}
                    </label>
                    <input
                      id={`g4d${k}`}
                      aria-label={`4D entry ${k + 1}`}
                      className={fieldClass}
                      value={e.text}
                      spellCheck={false}
                      placeholder={PLACEHOLDERS[k]}
                      onChange={(ev) => {
                        const text = ev.target.value;
                        setHyper((h) => ({ entries: h.entries.map((x, j) => (j === k ? { ...x, text } : x)) }), true);
                      }}
                    />
                  </div>
                  {c && !c.ok && (
                    <p role="alert" className="ml-14 mt-1 text-xs text-error">
                      {c.error.message}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="mt-2 text-xs text-text-muted">
            (x, y, z, w) in u and v is a surface; in t, a curve. Also: tesseract, calabiyau(n) for n from 2 to 6.
          </p>
          {sliderList}
        </Card>
        <Card>
          <div role="group" aria-label="4D turn" className="space-y-2">
            {W_PLANES.map((plane) => (
              <label key={plane} className="grid grid-cols-[3rem_minmax(0,1fr)_3.5rem] items-center gap-2 text-sm">
                <span className="font-mono text-text-secondary">{plane}</span>
                <input
                  type="range"
                  aria-label={`Turn ${plane}`}
                  min={0}
                  max={360}
                  step={1}
                  value={hyper.rotation[plane]}
                  className="w-full accent-accent"
                  onChange={(ev) => setTurn(plane, Number(ev.target.value))}
                />
                <span className="font-mono tabular-nums text-text-primary">{formatReal(Math.round(hyper.rotation[plane]), 3)}°</span>
              </label>
            ))}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant={spinning ? 'primary' : 'secondary'}
                className="py-1 text-sm"
                aria-pressed={spinning}
                onClick={() => setSpinning((s) => !s)}
              >
                {spinning ? '❚❚ Stop turning' : '▶ Auto-turn'}
              </Button>
              <Button type="button" variant="secondary" className="py-1 text-sm" onClick={() => setHyper({ rotation: { ...DEFAULT_ROTATION4D } })}>
                Reset turn
              </Button>
            </div>
            <p className="text-xs text-text-muted">Drag the picture for the other three turns (xy, xz, yz).</p>
          </div>
          <div role="group" aria-label="Projection" className="mt-3 flex flex-wrap gap-1">
            {PROJECTIONS_4D.map((p) => (
              <Button
                key={p}
                type="button"
                className="px-2 py-1 text-sm"
                variant={hyper.projection === p ? 'primary' : 'secondary'}
                aria-pressed={hyper.projection === p}
                onClick={() => setHyper({ projection: p })}
              >
                {PROJECTION_LABEL[p]}
              </Button>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-text-secondary">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={hyper.colorByW} onChange={(ev) => setHyper({ colorByW: ev.target.checked })} />
              Colour by w
            </label>
            <BoxSize size={hyper.size} onChange={(size) => setHyper({ size })} />
          </div>
        </Card>
        <RangeForm
          key={JSON.stringify(hyper.params)}
          title="Parameters"
          keys={['uMin', 'uMax', 'vMin', 'vMax', 'tMin', 'tMax']}
          values={hyper.params}
          session={session}
          valid={(p) => p['uMax']! > p['uMin']! && p['vMax']! > p['vMin']! && p['tMax']! > p['tMin']!}
          onApply={(params) => setHyper({ params: params as unknown as ParamRange3D })}
        />
      </div>
      <div className="space-y-4 min-w-0">
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" aria-label="Zoom in" onClick={() => setView(zoomView(hyper.view, 1.25))}>
            +
          </Button>
          <Button type="button" variant="secondary" aria-label="Zoom out" onClick={() => setView(zoomView(hyper.view, 0.8))}>
            −
          </Button>
          <Button type="button" variant="secondary" onClick={() => setView({ ...DEFAULT_VIEW3D })}>
            Reset view
          </Button>
          <span className="self-center text-xs text-text-muted">
            xw {formatReal(Math.round(hyper.rotation.xw), 3)}°, yw {formatReal(Math.round(hyper.rotation.yw), 3)}°, zw {formatReal(Math.round(hyper.rotation.zw), 3)}° ·{' '}
            {PROJECTION_LABEL[hyper.projection].toLowerCase()}
          </span>
        </div>
        <Graph3DCanvas meshes={meshes} range={range} view={hyper.view} onViewChange={setView} colorVars={COLOR_VARS} />
        <ColorKey meshes={meshes} label={(k) => `w of entry ${k + 1}, after the turn`} />
      </div>
    </div>
  );
}

/** Half the side of the 3D box, applied on Enter or leaving the field. */
function BoxSize({ size, onChange }: { size: number; onChange: (size: number) => void }) {
  const [text, setText] = useState(formatReal(size, 6));
  const [prev, setPrev] = useState(size);
  if (prev !== size) {
    setPrev(size);
    setText(formatReal(size, 6));
  }
  const apply = () => {
    const v = Number(text);
    if (Number.isFinite(v) && v > 0 && v <= 1e6) onChange(v);
    else setText(formatReal(size, 6));
  };
  return (
    <label className="flex items-center gap-2">
      Box ±
      <input
        aria-label="Box size"
        className={`${fieldClass} !w-20 !py-0.5`}
        value={text}
        onChange={(ev) => setText(ev.target.value)}
        onBlur={apply}
        onKeyDown={(ev) => {
          if (ev.key === 'Enter') apply();
        }}
      />
    </label>
  );
}
