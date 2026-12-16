import { useCallback, useMemo, useState, type ReactNode } from 'react';
import {
  compile3D,
  compileColor3D,
  GRAPH3D_PRESETS,
  createGraph3D,
  DEFAULT_VIEW3D,
  evaluateMath,
  formatReal,
  graphSession,
  isValidRange3D,
  meshOf,
  syncSliders,
  toReal,
  zoomView,
  type Graph3DState,
  type GraphState,
  type MathSession,
  type ParamRange3D,
  type Range3D,
  type ColorMap3D,
  type Graph3DEntry,
  type Mesh3D,
  type View3D,
} from '@forge/sdk';
import { Card } from '../ui/Card.tsx';
import { Button } from '../ui/Button.tsx';
import { Graph3DCanvas } from './Graph3DCanvas.tsx';

export const fieldClass =
  'w-full min-w-0 bg-surface-tertiary border border-border-default rounded-md px-2 py-1 font-mono text-sm text-text-primary placeholder:text-text-muted focus:outline-none focus:border-border-focus';

/** Entry colours: the first three curve tokens. */
export const COLOR_VARS = ['--color-accent', '--color-info', '--color-success'] as const;

/** Mesh cells across: 40 keeps a drag smooth; the SDK caps it at 80. */
const MESH_CELLS = 40;

const PLACEHOLDERS = ['z = sin(x) cos(y)', '(3cos(u)sin(v), 3sin(u)sin(v), 3cos(v))', '(2cos(t), 2sin(t), t/3)'];

function readNumber(text: string, session: MathSession): number | null {
  if (text.trim() === '') return null;
  const r = evaluateMath(text, { session });
  if (!r.ok) return null;
  try {
    return toReal(r.value, 'value');
  } catch {
    return null;
  }
}

/**
 * The 3D kind of graph mode (M-42, F-39 C10): up to three entries (surfaces z = f(x, y),
 * parametric surfaces in u, v and space curves in t), typed x/y/z and parameter ranges, the
 * shared sliders, and the turnable canvas. Web first: the phone keeps these entries unchanged.
 */
export function Graph3DPanel({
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
  const space = graph.space ?? createGraph3D();
  const sliders = graph.sliders;
  const live = useMemo(() => graphSession({ ...graph, ...(sliders ? { sliders } : {}) }, session), [graph, sliders, session]);
  const compiled = useMemo(() => space.entries.map((e) => (e.text.trim() === '' ? null : compile3D(e.text, live))), [space.entries, live]);
  const colors = useMemo(() => space.entries.map((e) => compileColor3D(e.color ?? '', live)), [space.entries, live]);
  const meshes = useMemo(
    () =>
      compiled.map((c, k) => {
        if (!c || !c.ok || !space.entries[k]!.visible) return null;
        const col = colors[k]!;
        const color = col.ok && col.value ? { fn: col.value, map: space.entries[k]!.colorMap ?? 'ramp' } : null;
        return meshOf(c.value, space.range, space.params, MESH_CELLS, color);
      }),
    [compiled, colors, space.entries, space.range, space.params],
  );
  const [hint, setHint] = useState<string | null>(null);

  const setSpace = useCallback(
    (patch: Partial<Graph3DState>, sync = false) =>
      setGraph((g) => {
        const next = { ...g, space: { ...(g.space ?? createGraph3D()), ...patch } };
        return sync ? syncSliders(next, session) : next;
      }),
    [setGraph, session],
  );
  const setView = useCallback((view: View3D) => setSpace({ view }), [setSpace]);
  const setEntry = (k: number, patch: Partial<Graph3DEntry>, sync = false) =>
    setSpace({ entries: space.entries.map((x, j) => (j === k ? { ...x, ...patch } : x)) }, sync);

  return (
    <div className="grid gap-4 lg:grid-cols-[22rem_minmax(0,1fr)]">
      <div className="space-y-4">
        <Card>
          {kindGroup}
          <label className="mb-2 flex items-center gap-2 text-xs text-text-secondary">
            Examples
            <select
              aria-label="3D examples"
              className={`${fieldClass} text-xs`}
              value=""
              onChange={(ev) => {
                const p = GRAPH3D_PRESETS[Number(ev.target.value)];
                if (!p) return;
                // The first blank entry, else entry 1.
                const free = space.entries.findIndex((e) => e.text.trim() === '');
                const k = free < 0 ? 0 : free;
                setSpace({ entries: space.entries.map((x, j) => (j === k ? { ...p.entry } : x)), ...(p.range ? { range: { ...p.range } } : {}) }, true);
                setHint(p.hint);
              }}
            >
              <option value="">Pick one to try…</option>
              {GRAPH3D_PRESETS.map((p, i) => (
                <option key={p.name} value={i}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          {hint && <p className="mb-2 text-xs text-text-muted">{hint}</p>}
          <ul className="space-y-2" aria-label="3D entries">
            {space.entries.map((e, k) => {
              const c = compiled[k];
              return (
                <li key={k}>
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      aria-label={`Show 3D entry ${k + 1}`}
                      checked={e.visible}
                      onChange={(ev) => setEntry(k, { visible: ev.target.checked })}
                      style={{ accentColor: `var(${COLOR_VARS[k]})` }}
                    />
                    <span aria-hidden="true" className="inline-block w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: `var(${COLOR_VARS[k]})` }} />
                    <label className="font-mono text-sm text-text-secondary w-8 shrink-0" htmlFor={`g3d${k}`}>
                      {k + 1}
                    </label>
                    <input
                      id={`g3d${k}`}
                      aria-label={`3D entry ${k + 1}`}
                      className={fieldClass}
                      value={e.text}
                      spellCheck={false}
                      placeholder={PLACEHOLDERS[k]}
                      onChange={(ev) => setEntry(k, { text: ev.target.value }, true)}
                    />
                  </div>
                  {c && !c.ok && (
                    <p role="alert" className="ml-14 mt-1 text-xs text-error">
                      {c.error.message}
                    </p>
                  )}
                  {c && c.ok && c.value.kind === 'complex' && (
                    <p className="ml-14 mt-1 text-xs text-text-muted">Height |w|, colour the angle of w</p>
                  )}
                  {c && c.ok && c.value.kind !== 'complex' && (
                    <ColorRow index={k} entry={e} error={colors[k]!.ok ? null : colors[k]!.error.message} onChange={(patch) => setEntry(k, patch, true)} />
                  )}
                </li>
              );
            })}
          </ul>
          <p className="mt-2 text-xs text-text-muted">
            z = f(x, y) is a surface; (x, y, z) in u and v is a surface; in t, a curve; w = f(z) is a complex function.
          </p>
          {sliderList}
        </Card>
        <RangeForm
          key={JSON.stringify(space.range)}
          title="Box"
          keys={['xMin', 'xMax', 'yMin', 'yMax', 'zMin', 'zMax']}
          values={space.range}
          session={session}
          valid={(r) => isValidRange3D(r as unknown as Range3D)}
          onApply={(range) => setSpace({ range: range as unknown as Range3D })}
        />
        <RangeForm
          key={JSON.stringify(space.params)}
          title="Parameters"
          keys={['uMin', 'uMax', 'vMin', 'vMax', 'tMin', 'tMax']}
          values={space.params}
          session={session}
          valid={(p) => p['uMax']! > p['uMin']! && p['vMax']! > p['vMin']! && p['tMax']! > p['tMin']!}
          onApply={(params) => setSpace({ params: params as unknown as ParamRange3D })}
        />
      </div>
      <div className="space-y-4 min-w-0">
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" aria-label="Zoom in" onClick={() => setView(zoomView(space.view, 1.25))}>
            +
          </Button>
          <Button type="button" variant="secondary" aria-label="Zoom out" onClick={() => setView(zoomView(space.view, 0.8))}>
            −
          </Button>
          <Button type="button" variant="secondary" onClick={() => setView({ ...DEFAULT_VIEW3D })}>
            Reset view
          </Button>
          <span className="self-center text-xs text-text-muted">
            turn {formatReal(space.view.yaw, 3)}°, tilt {formatReal(space.view.pitch, 3)}°
          </span>
        </div>
        <Graph3DCanvas meshes={meshes} range={space.range} view={space.view} onViewChange={setView} colorVars={COLOR_VARS} />
        <ColorKey meshes={meshes} />
      </div>
    </div>
  );
}

/** "Colour by" a second expression for one entry, and its colour map. */
function ColorRow({
  index,
  entry,
  error,
  onChange,
}: {
  index: number;
  entry: Graph3DEntry;
  error: string | null;
  onChange: (patch: Partial<Graph3DEntry>) => void;
}) {
  const n = index + 1;
  return (
    <div className="ml-14 mt-1">
      <div className="flex items-center gap-2">
        <label className="text-xs text-text-secondary whitespace-nowrap" htmlFor={`g3dc${index}`}>
          colour by
        </label>
        <input
          id={`g3dc${index}`}
          aria-label={`Colour 3D entry ${n} by`}
          className={`${fieldClass} !py-0.5 text-xs`}
          value={entry.color ?? ''}
          spellCheck={false}
          placeholder="height (or e.g. sqrt(x^2 + y^2))"
          onChange={(ev) => onChange({ color: ev.target.value })}
        />
        <select
          aria-label={`Colour map ${n}`}
          className={`${fieldClass} !w-auto !py-0.5 text-xs`}
          value={entry.colorMap ?? 'ramp'}
          onChange={(ev) => onChange({ colorMap: ev.target.value as ColorMap3D })}
        >
          <option value="ramp">ramp</option>
          <option value="wheel">wheel (angle)</option>
        </select>
      </div>
      {error && (
        <p role="alert" className="mt-1 text-xs text-error">
          {error}
        </p>
      )}
    </div>
  );
}

const WHEEL_GRADIENT = 'linear-gradient(to right, hsl(0 70% 50%), hsl(60 70% 50%), hsl(120 70% 50%), hsl(180 70% 50%), hsl(240 70% 50%), hsl(300 70% 50%), hsl(360 70% 50%))';

/** What the colours mean, for each entry coloured by a value (one row per entry). */
export function ColorKey({ meshes, label }: { meshes: readonly (Mesh3D | null)[]; label?: (entry: number) => string }) {
  const rows: { k: number; m: Mesh3D }[] = [];
  meshes.forEach((m, place) => {
    const k = m?.entry ?? place;
    if (m && m.wMap && m.wMin !== undefined && m.wMax !== undefined && !rows.some((r) => r.k === k)) rows.push({ k, m });
  });
  if (rows.length === 0) return null;
  return (
    <ul aria-label="Colour key" className="space-y-1">
      {rows.map(({ k, m }) => (
        <li key={k} className="flex items-center gap-2 text-xs text-text-secondary">
          <span aria-hidden="true" className="inline-block w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: `var(${COLOR_VARS[k]})` }} />
          <span className="font-mono tabular-nums">{m.wMap === 'wheel' ? '−π' : formatReal(m.wMin!, 4)}</span>
          <span
            aria-hidden="true"
            className="inline-block h-2 w-32 rounded"
            style={{ background: m.wMap === 'wheel' ? WHEEL_GRADIENT : 'linear-gradient(to right, var(--color-info), var(--color-accent))' }}
          />
          <span className="font-mono tabular-nums">{m.wMap === 'wheel' ? 'π' : formatReal(m.wMax!, 4)}</span>
          <span className="text-text-muted">{label ? label(k) : `${m.wMap === 'wheel' ? 'angle' : 'colour value'} of entry ${k + 1}`}</span>
        </li>
      ))}
    </ul>
  );
}

export function RangeForm({
  title,
  keys,
  values,
  session,
  valid,
  onApply,
}: {
  title: string;
  keys: readonly string[];
  values: object;
  session: MathSession;
  valid: (v: Record<string, number>) => boolean;
  onApply: (v: Record<string, number>) => void;
}) {
  const start = values as Record<string, number>;
  const [text, setText] = useState<Record<string, string>>(() => Object.fromEntries(keys.map((k) => [k, formatReal(start[k]!, 8)])));
  const [bad, setBad] = useState(false);
  return (
    <Card>
      <form
        aria-label={title}
        className="grid grid-cols-2 gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const v = Object.fromEntries(keys.map((k) => [k, readNumber(text[k] ?? '', session) ?? NaN]));
          const ok = valid(v) && Object.values(v).every(Number.isFinite);
          setBad(!ok);
          if (ok) onApply(v);
        }}
      >
        {keys.map((k) => (
          <label key={k} className="text-xs text-text-secondary">
            {k}
            <input aria-label={k} className={fieldClass} value={text[k] ?? ''} onChange={(e) => setText((t) => ({ ...t, [k]: e.target.value }))} />
          </label>
        ))}
        <Button type="submit" variant="secondary" className="col-span-2 py-1 text-sm">
          Apply {title.toLowerCase()}
        </Button>
        {bad && (
          <p role="alert" className="col-span-2 text-xs text-error">
            Each min must be below its max
          </p>
        )}
      </form>
    </Card>
  );
}
