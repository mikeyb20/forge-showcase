import { useMemo, useRef, useState } from 'react';
import { PanResponder, Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
// The gesture-handler ScrollView, so the graph's drag and pinch can make the page scroll wait (fix item 37).
import { ScrollView } from 'react-native-gesture-handler';
import {
  DEFAULT_PLOT_WINDOW,
  clearScatter,
  clearStatPlot,
  statPlotShapes,
  compileGraph,
  entryExtras,
  setSequenceRange,
  setSlider,
  SLIDER_SPEEDS,
  syncSliders,
  type GraphSlider,
  defaultParamRange,
  formatReal,
  graphEntryLabel,
  sampleCurve,
  zoomWindow,
  type GraphKind,
  type GraphState,
  type MathSession,
  type PlotWindow,
  type ResolvedTheme,
  DEFAULT_VIEW3D,
  zoomView,
  type Graph3DEntry,
} from '@forge/sdk';
import { makeStyles } from '../../theme/makeStyles.ts';
import { useTheme } from '../../theme/useTheme.ts';
import { Button } from '../ui/Button.tsx';
import { GraphView, type GraphViewCurve } from './GraphView.tsx';
import { useSliderPlay } from '../../state/sliderPlay.ts';
import { graphHeight } from '../../state/calculatorLayout.ts';
import { GRAPH_TOOLS, analyseGraph, type GraphAnalysis, type GraphTool } from '../../state/graphAnalyse.ts';
import { landscapeFormulas, type LandscapeLayout } from '../../state/graphLandscape.ts';
import { FormulaList } from './FormulaList.tsx';
import { phoneMeshes, spaceOf } from '../../state/graph3dView.ts';
import { Graph3DView } from './Graph3DView.tsx';
import { Graph3DEntries } from './Graph3DEntries.tsx';

/** The six curve colours, the same theme tokens as the web graph. */
export function curveColors(t: ResolvedTheme): string[] {
  return [t.accent, t.info, t.success, t.warning, t.error, t.accentSecondary];
}

const KINDS: { kind: GraphKind; label: string }[] = [
  { kind: 'function', label: 'y = f(x)' },
  { kind: 'parametric', label: 'Param' },
  { kind: 'polar', label: 'Polar' },
  { kind: '3d', label: '3D' },
];

interface GraphPanelProps {
  graph: GraphState;
  session: MathSession;
  onChange: (next: GraphState) => void;
  /** Sideways (E15): graph left at full height, formulas listed right; the rest stays upright. */
  landscape?: LandscapeLayout;
}

/**
 * Graph mode on the phone (M-31, F-23, AC-100): up to 6 curves (function, parametric, polar),
 * drag and pinch on the graph, zoom buttons, trace, and zeros / min / max / intersect. Uses
 * the scientific session, so its variables and f(x) definitions can be graphed.
 */
export function GraphPanel({ graph, session, onChange, landscape }: GraphPanelProps) {
  const t = useTheme();
  const styles = useStyles();
  const colors = curveColors(t);
  const [traceOn, setTraceOn] = useState(false);
  const [traceCurve, setTraceCurve] = useState(0);
  const [traceX, setTraceX] = useState<number | null>(null);
  const [tool, setTool] = useState<GraphTool>('zero');
  const [curveA, setCurveA] = useState(0);
  const [curveB, setCurveB] = useState(1);
  const [result, setResult] = useState<GraphAnalysis | null>(null);
  // Play sliders as time (item 23 step 5a), as on the web; stops when the app is in the background.
  const play = useSliderPlay(graph, onChange);
  // One page that scrolls (fix item 37): the graph has a fixed share of the screen (bigger
  // when enlarged) and the entries, sliders and Analyse sit below it at their full height.
  const [enlarged, setEnlarged] = useState(false);
  const { height: windowHeight } = useWindowDimensions();
  const pageRef = useRef<ScrollView>(null);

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
  // Fewer samples than the web: one per ~1.5 px of a phone screen keeps a pinch smooth.
  const extras = useMemo(() => {
    const g: GraphState = { kind, entries, window: win, tMin, tMax, ...(sliders ? { sliders } : {}) };
    return compiled
      .filter((c) => (c.f || c.shape) && entries[c.index]!.visible)
      .map((c) => ({ c, extra: entryExtras(g, c, 300, session, 0.75), segments: sampleCurve(g, c, 300, session) }));
  }, [kind, entries, win, tMin, tMax, sliders, compiled, session]);
  const curves: GraphViewCurve[] = useMemo(
    () =>
      extras.flatMap(({ c, extra, segments }) => {
        const color = colors[c.index]!;
        const out: GraphViewCurve[] = [
          {
            key: String(c.index),
            segments,
            color,
            ...(extra.fill ? { fill: extra.fill } : {}),
            ...(extra.points ? { points: extra.points } : {}),
            dashed: extra.dashed,
          },
        ];
        // A slope field's marks (AC-237).
        if (extra.field) out.push({ key: `s${c.index}`, segments: extra.field, color, thin: true });
        // f′ dashed and the tangent line (AC-253).
        if (extra.derivative) out.push({ key: `d${c.index}`, segments: extra.derivative, color, dashed: true });
        if (extra.tangent) out.push({ key: `t${c.index}`, segments: [extra.tangent.line], color });
        return out;
      }),
    // colors comes from t, the theme.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [extras, t],
  );
  const tangents = extras.filter((e) => e.extra.tangent);
  const sequences = extras.filter((e) => e.extra.sequence).map((e) => ({ index: e.c.index, terms: e.extra.sequence! }));

  const fnCurves = kind === 'function' ? drawable : [];
  const pick = (i: number) => fnCurves.find((c) => c.index === i) ?? fnCurves[0];
  const traced = traceOn ? pick(traceCurve) : undefined;
  const nextCurve = (i: number) => {
    if (fnCurves.length === 0) return i;
    const k = fnCurves.findIndex((c) => c.index === i);
    return fnCurves[(k + 1) % fnCurves.length]!.index;
  };

  function update(patch: Partial<GraphState>) {
    // Sliders follow the free names in the entries (M-40, AC-231).
    onChange(patch.entries || patch.kind ? syncSliders({ ...graph, ...patch }, session) : { ...graph, ...patch });
    setResult(null);
  }

  function setWindow(w: PlotWindow) {
    onChange({ ...graph, window: w });
  }

  function setEntry(i: number, patch: Partial<GraphState['entries'][number]>) {
    update({ entries: entries.map((e, k) => (k === i ? { ...e, ...patch } : e)) });
  }

  function setKind(next: GraphKind) {
    if (next === kind) return;
    update({ kind: next, ...(next === 'parametric' || next === 'polar' ? defaultParamRange(session) : {}), ...(next === '3d' ? { space } : {}) });
    setTraceOn(false);
  }

  // 3D surfaces (E16, D-133): their own entries and view in graph.space; sliders are shared.
  const is3d = kind === '3d';
  const space = spaceOf(graph);
  const [moving3d, setMoving3d] = useState(false);
  const phone3d = useMemo(() => (is3d ? phoneMeshes(graph, session, moving3d) : null), [is3d, graph, session, moving3d]);
  function setSpace(patch: Partial<typeof space>) {
    const next = { ...graph, space: { ...space, ...patch } };
    onChange(patch.entries ? syncSliders(next, session) : next);
  }
  function setEntry3d(i: number, patch: Partial<Graph3DEntry>) {
    setSpace({ entries: space.entries.map((e, k) => (k === i ? { ...e, ...patch } : e)) });
  }
  const zoomIn = () => (is3d ? setSpace({ view: zoomView(space.view, 1.25) }) : setWindow(zoomWindow(win, 0.5)));
  const zoomOut = () => (is3d ? setSpace({ view: zoomView(space.view, 0.8) }) : setWindow(zoomWindow(win, 2)));
  const resetView = () => (is3d ? setSpace({ view: { ...DEFAULT_VIEW3D } }) : setWindow({ ...DEFAULT_PLOT_WINDOW }));

  const traceText =
    traced?.f && traceX !== null
      ? `y${traced.index + 1}: x = ${formatReal(traceX, 6)}, y = ${Number.isFinite(traced.f(traceX)) ? formatReal(traced.f(traceX), 6) : 'undefined'}`
      : null;

  const statPlot = graph.statPlot;
  const statShapes = useMemo(() => (statPlot ? statPlotShapes(statPlot) : null), [statPlot]);

  const plot = (h: number) => (
    <>
      {kind === '4d' ? (
        // Fix 23 is web first (AC-245): the 4D entries stay in the stored graph, untouched here.
        <Text style={styles.readout} accessibilityLabel="4D note">
          4D graphs are on the web for now. Your 4D entries are kept; pick a kind above to graph here.
        </Text>
      ) : is3d ? (
        <Graph3DView
          meshes={phone3d?.meshes ?? []}
          range={space.range}
          view={space.view}
          onViewChange={(view) => setSpace({ view })}
          onMovingChange={setMoving3d}
          colors={colors}
          height={h}
          {...(landscape ? {} : { scrollRef: pageRef })}
        />
      ) : (
        <GraphView
          window={win}
          curves={curves}
          markers={[
            ...(result?.markers ?? []).map((m) => ({ x: m.x, y: m.y, color: colors[m.curve]! })),
            ...tangents.map(({ c, extra }) => ({ x: extra.tangent!.x, y: extra.tangent!.y, color: colors[c.index]! })),
          ]}
          scatter={graph.scatter ?? null}
          statShapes={statShapes}
          trace={traced?.f ? { f: traced.f, color: colors[traced.index]! } : null}
          traceX={traceX}
          onTraceX={setTraceX}
          onWindowChange={setWindow}
          height={h}
          {...(landscape ? {} : { scrollRef: pageRef })}
        />
      )}
    </>
  );

  if (landscape) {
    return (
      <>
        <View style={{ width: landscape.graph.width, height: landscape.graph.height }}>{plot(landscape.graph.height)}</View>
        <FormulaList
          rows={landscapeFormulas(graph)}
          colors={colors}
          width={landscape.list.width}
          onToggle={(i) => (is3d ? setEntry3d(i, { visible: !space.entries[i]!.visible }) : setEntry(i, { visible: !entries[i]!.visible }))}
          onZoomIn={zoomIn}
          onZoomOut={zoomOut}
          onReset={resetView}
        />
      </>
    );
  }

  return (
    <ScrollView ref={pageRef} style={styles.panel} contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
      <View style={styles.row}>
        {KINDS.map((k) => (
          <View key={k.kind} style={styles.cell}>
            <Button dense variant={kind === k.kind ? 'primary' : 'secondary'} label={k.label} onPress={() => setKind(k.kind)} fullWidth />
          </View>
        ))}
      </View>

      {plot(graphHeight(windowHeight, enlarged))}
      {traceText && (
        <Text style={styles.readout} accessibilityLabel="Trace">
          {traceText}
        </Text>
      )}

      <View style={styles.row}>
        <View style={styles.cell}>
          <Button dense variant="secondary" label="+" onPress={zoomIn} fullWidth />
        </View>
        <View style={styles.cell}>
          <Button dense variant="secondary" label="−" onPress={zoomOut} fullWidth />
        </View>
        <View style={styles.cell}>
          <Button dense variant="secondary" label="Reset" onPress={resetView} fullWidth />
        </View>
        <View style={styles.cell}>
          <Button dense variant={enlarged ? 'primary' : 'secondary'} label={enlarged ? 'Smaller' : 'Bigger'} onPress={() => setEnlarged((v) => !v)} fullWidth />
        </View>
        {kind === 'function' && (
          <View style={styles.cell}>
            <Button
              dense
              variant={traceOn ? 'primary' : 'secondary'}
              label="Trace"
              onPress={() => {
                setTraceOn((v) => !v);
                setTraceX((win.xMin + win.xMax) / 2);
              }}
              fullWidth
            />
          </View>
        )}
      </View>

      <View style={styles.below}>
        {traceOn && fnCurves.length > 1 && (
          <Button variant="ghost" label={`Tracing y${(traced?.index ?? 0) + 1} (tap to change)`} onPress={() => setTraceCurve(nextCurve(traced?.index ?? 0))} />
        )}
        {graph.scatter && <Button variant="ghost" label="Clear points" onPress={() => update(clearScatter(graph))} />}
        {graph.statPlot && (
          <Button
            variant="ghost"
            label={graph.statPlot.kind === 'box' ? 'Clear box plot' : 'Clear histogram'}
            onPress={() => update(clearStatPlot(graph))}
          />
        )}

        {sequences.length > 0 && (
          <View style={styles.slider}>
            <View style={styles.entryRow}>
              <Text style={styles.small}>n from</Text>
              <TextInput
                defaultValue={String(seqRange?.nMin ?? 1)}
                accessibilityLabel="Sequence n from"
                keyboardType="numbers-and-punctuation"
                onEndEditing={(ev) => onChange(setSequenceRange(graph, Number(ev.nativeEvent.text), seqRange?.nMax ?? 20))}
                style={[styles.input, styles.bound]}
              />
              <Text style={styles.small}>to</Text>
              <TextInput
                defaultValue={String(seqRange?.nMax ?? 20)}
                accessibilityLabel="Sequence n to"
                keyboardType="numbers-and-punctuation"
                onEndEditing={(ev) => onChange(setSequenceRange(graph, seqRange?.nMin ?? 1, Number(ev.nativeEvent.text)))}
                style={[styles.input, styles.bound]}
              />
            </View>
            {sequences.map((q) => (
              <Text key={q.index} selectable style={[styles.readout, { color: colors[q.index] }]} accessibilityLabel={`Terms of ${q.terms.name}`}>
                {q.terms.name}(n), n = {q.terms.ns[0]}…: {q.terms.values.map((v) => (Number.isFinite(v) ? formatReal(v, 6) : '—')).join(', ')}
              </Text>
            ))}
          </View>
        )}

        {(sliders ?? []).length > 0 && (
          <View style={styles.entryRow}>
            <Text style={styles.small}>Play speed</Text>
            {SLIDER_SPEEDS.map((sp) => (
              <Pressable
                key={sp}
                accessibilityRole="button"
                accessibilityLabel={`Play speed ${sp}×`}
                accessibilityState={{ selected: play.speed === sp }}
                onPress={() => play.setSpeed(sp)}
                style={[styles.play, play.speed === sp && { backgroundColor: t.accent, borderColor: t.accent }]}
              >
                <Text style={[styles.small, play.speed === sp && { color: t.onAccent }]}>{sp}×</Text>
              </Pressable>
            ))}
          </View>
        )}
        {(sliders ?? []).map((sl) => (
          <SliderRow
            key={sl.name}
            slider={sl}
            playing={play.isPlaying(sl.name)}
            onPlay={() => play.toggle(sl.name)}
            onChange={(patch) => onChange(setSlider(graph, sl.name, patch))}
          />
        ))}

        {is3d && <Graph3DEntries entries={space.entries} errors={phone3d?.errors ?? []} colors={colors} onChange={setEntry3d} />}

        {(is3d ? [] : entries).map((e, i) => (
          <View key={i} style={styles.entry}>
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: e.visible }}
              accessibilityLabel={`Show curve ${i + 1}`}
              onPress={() => setEntry(i, { visible: !e.visible })}
              style={[styles.dot, { backgroundColor: e.visible ? colors[i] : 'transparent', borderColor: colors[i] }]}
            />
            <View style={styles.entryFields}>
              <View style={styles.entryRow}>
                <Text style={styles.label}>{graphEntryLabel(kind, i, 'x')}</Text>
                <TextInput
                  value={e.text}
                  onChangeText={(v) => setEntry(i, { text: v })}
                  accessibilityLabel={graphEntryLabel(kind, i, 'x')}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={styles.input}
                  placeholderTextColor={t.textMuted}
                />
              </View>
              {kind === 'parametric' && (
                <View style={styles.entryRow}>
                  <Text style={styles.label}>{graphEntryLabel(kind, i, 'y')}</Text>
                  <TextInput
                    value={e.textY}
                    onChangeText={(v) => setEntry(i, { textY: v })}
                    accessibilityLabel={graphEntryLabel(kind, i, 'y')}
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={styles.input}
                  />
                </View>
              )}
              {compiled.find((c) => c.index === i)?.error && (
                <Text style={styles.error}>{compiled.find((c) => c.index === i)!.error!.message}</Text>
              )}
              {kind === 'function' && compiled.find((c) => c.index === i)?.shape?.kind === 'function' && (
                <View style={styles.entryRow}>
                  <Pressable
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: e.derivative === true }}
                    accessibilityLabel={`Derivative of y${i + 1}`}
                    onPress={() => setEntry(i, e.derivative ? { derivative: undefined } : { derivative: true })}
                    style={styles.step}
                  >
                    <Text style={[styles.small, e.derivative && { color: colors[i] }]}>f′ {e.derivative ? 'on' : 'off'}</Text>
                  </Pressable>
                  <Text style={styles.small}>tangent x =</Text>
                  <TextInput
                    value={e.tangentAt ?? ''}
                    onChangeText={(v) => setEntry(i, v === '' ? { tangentAt: undefined } : { tangentAt: v })}
                    accessibilityLabel={`Tangent x for y${i + 1}`}
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder="none"
                    placeholderTextColor={t.textMuted}
                    style={[styles.input, styles.bound]}
                  />
                </View>
              )}
              {(() => {
                const x = extras.find((q) => q.c.index === i)?.extra;
                if (x?.tangent) return <Text style={styles.small}>slope at x = {formatReal(x.tangent.x, 6)}: {formatReal(x.tangent.slope, 6)}</Text>;
                if (x?.tangentError) return <Text style={styles.error}>{x.tangentError}</Text>;
                return null;
              })()}
            </View>
          </View>
        ))}

        {kind === 'function' && fnCurves.length > 0 && (
          <View style={styles.analyse}>
            <Text style={styles.heading}>Analyse (visible x range)</Text>
            <View style={styles.row}>
              {GRAPH_TOOLS.map((g) => (
                <View key={g.tool} style={styles.cell}>
                  <Button dense variant={tool === g.tool ? 'primary' : 'secondary'} label={g.label} onPress={() => setTool(g.tool)} fullWidth />
                </View>
              ))}
            </View>
            <View style={styles.row}>
              <View style={styles.cell}>
                <Button dense variant="ghost" label={`Curve y${(pick(curveA)?.index ?? 0) + 1}`} onPress={() => setCurveA(nextCurve(pick(curveA)?.index ?? 0))} fullWidth />
              </View>
              {tool === 'intersect' && (
                <View style={styles.cell}>
                  <Button dense variant="ghost" label={`With y${(pick(curveB)?.index ?? 0) + 1}`} onPress={() => setCurveB(nextCurve(pick(curveB)?.index ?? 0))} fullWidth />
                </View>
              )}
              <View style={styles.cell}>
                <Button dense label="Find" onPress={() => setResult(analyseGraph(tool, pick(curveA), pick(curveB), win))} fullWidth />
              </View>
            </View>
            {result?.lines.map((line, k) => (
              <Text key={k} style={styles.result}>
                {line}
              </Text>
            ))}
          </View>
        )}
      </View>
    </ScrollView>
  );
}

const useStyles = makeStyles((t) => ({
  panel: { flex: 1 },
  slider: { gap: 4, paddingVertical: 4 },
  track: { flex: 1, height: 28, justifyContent: 'center', borderRadius: t.radMd, backgroundColor: t.surfaceTertiary, overflow: 'hidden' },
  trackFill: { height: 28, opacity: 0.6 },
  step: { paddingHorizontal: 10, paddingVertical: 4 },
  play: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: t.radMd, borderWidth: 1, borderColor: t.borderDefault },
  bound: { flex: 1, minWidth: 0 },
  small: { color: t.textSecondary, fontSize: t.fontSizeXs },
  row: { flexDirection: 'row', gap: 8 },
  cell: { flex: 1 },
  readout: { color: t.textPrimary, fontFamily: 'monospace', fontSize: t.fontSizeSm },
  scrollContent: { gap: 8, paddingBottom: t.spaceLg },
  below: { gap: 8 },
  entry: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dot: { width: 18, height: 18, borderRadius: 9, borderWidth: 2 },
  entryFields: { flex: 1, gap: 4 },
  entryRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  label: { color: t.textSecondary, fontFamily: 'monospace', fontSize: t.fontSizeSm, minWidth: 48 },
  input: {
    flex: 1,
    backgroundColor: t.surfaceTertiary,
    color: t.textPrimary,
    fontFamily: 'monospace',
    fontSize: t.fontSizeSm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.borderDefault,
    borderRadius: t.radMd,
    paddingHorizontal: t.spaceSm,
    paddingVertical: 4,
  },
  error: { color: t.error, fontSize: t.fontSizeSm },
  analyse: { gap: 8, marginTop: 4 },
  heading: { color: t.textSecondary, fontSize: t.fontSizeSm },
  result: { color: t.textPrimary, fontFamily: 'monospace', fontSize: t.fontSizeSm },
}));

/** One slider (AC-231): drag the track, or step with − and +; min, max and step are editable. */
function SliderRow({
  slider,
  playing,
  onPlay,
  onChange,
}: {
  slider: GraphSlider;
  playing: boolean;
  onPlay: () => void;
  onChange: (patch: Partial<Omit<GraphSlider, 'name'>>) => void;
}) {
  const t = useTheme();
  const styles = useStyles();
  const width = useRef(1);
  const latest = useRef(slider);
  latest.current = slider;
  const snap = (v: number) => {
    const s = latest.current;
    const k = Math.round((v - s.min) / s.step);
    return Math.min(s.max, Math.max(s.min, Number((s.min + k * s.step).toPrecision(12))));
  };
  const at = (x: number) => {
    const s = latest.current;
    onChange({ value: snap(s.min + (Math.min(Math.max(x, 0), width.current) / width.current) * (s.max - s.min)) });
  };
  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (e) => at(e.nativeEvent.locationX),
      onPanResponderMove: (e) => at(e.nativeEvent.locationX),
    }),
  ).current;
  const frac = (slider.value - slider.min) / (slider.max - slider.min);
  const bound = (key: 'min' | 'max' | 'step', label: string) => (
    <TextInput
      defaultValue={formatReal(slider[key], 6)}
      accessibilityLabel={`${slider.name} ${label}`}
      keyboardType="numbers-and-punctuation"
      onEndEditing={(e) => {
        const v = Number(e.nativeEvent.text);
        if (Number.isFinite(v)) onChange({ [key]: v });
      }}
      style={[styles.input, styles.bound]}
      placeholderTextColor={t.textMuted}
    />
  );
  return (
    <View style={styles.slider} accessibilityLabel={`Slider ${slider.name}`}>
      <View style={styles.entryRow}>
        <Text style={styles.label}>
          {slider.name} = {formatReal(slider.value, 6)}
        </Text>
        <Pressable accessibilityLabel={`Less ${slider.name}`} onPress={() => onChange({ value: snap(slider.value - slider.step) })} style={styles.step}>
          <Text style={styles.label}>−</Text>
        </Pressable>
        <View
          style={styles.track}
          onLayout={(e) => (width.current = Math.max(1, e.nativeEvent.layout.width))}
          accessibilityRole="adjustable"
          accessibilityValue={{ min: slider.min, max: slider.max, now: slider.value }}
          {...pan.panHandlers}
        >
          <View style={[styles.trackFill, { width: `${Math.round(frac * 100)}%`, backgroundColor: t.accent }]} />
        </View>
        <Pressable accessibilityLabel={`More ${slider.name}`} onPress={() => onChange({ value: snap(slider.value + slider.step) })} style={styles.step}>
          <Text style={styles.label}>+</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={playing ? `Pause ${slider.name}` : `Play ${slider.name}`}
          accessibilityState={{ selected: playing }}
          onPress={onPlay}
          style={[styles.play, playing && { backgroundColor: t.accent, borderColor: t.accent }]}
        >
          <Text style={[styles.label, playing && { color: t.onAccent }]}>{playing ? '❚❚' : '▶'}</Text>
        </Pressable>
      </View>
      <View style={styles.entryRow}>
        <Text style={styles.small}>min</Text>
        {bound('min', 'min')}
        <Text style={styles.small}>max</Text>
        {bound('max', 'max')}
        <Text style={styles.small}>step</Text>
        {bound('step', 'step')}
      </View>
    </View>
  );
}
