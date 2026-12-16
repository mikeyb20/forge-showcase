import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { useFocusEffect, useIsFocused, useNavigation } from '@react-navigation/native';
import { StatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions, type TextStyle } from 'react-native';
import {
  applyKey,
  clearScientificHistory,
  clearScientificMemory,
  initialCalcState,
  insertAtCursor,
  runScientificLine,
  scientificVariables,
  setScientificAngle,
  setScientificExact,
  type CalcKey,
  type CalculatorMode,
  type FitData,
  type OdeData,
  type GraphStatPlot,
  type GraphState,
  type ScientificState,
} from '@forge/sdk';
import { makeStyles } from '../theme/makeStyles.ts';
import { useTheme } from '../theme/useTheme.ts';
import { Button } from '../components/ui/Button.tsx';
import { calculatorStore } from '../state/calculatorStore.ts';
import { historyHeight } from '../state/calculatorLayout.ts';
import { GraphPanel } from '../components/calculator/GraphPanel.tsx';
import { KeyboardAvoidingScreen } from '../components/ui/KeyboardAvoidingScreen.tsx';
import { ToolsPanel } from '../components/calculator/ToolsPanel.tsx';
import { useScreenOrientation } from '../hooks/useScreenOrientation.ts';
import { setTabBarHidden } from '../navigation/tabBarVisibility.ts';
import { isLandscape, landscapeLayout, orientationFor } from '../state/graphLandscape.ts';
import {
  KEY_PAGES,
  NUMBER_MODES,
  keyRows,
  keysForPage,
  numberModeOf,
  withNumberMode,
  type KeyPage,
} from '../state/calculatorTools.ts';

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';
interface KeySpec {
  glyph: string;
  key: CalcKey;
  variant: Variant;
}

// Same logical 5×4 layout as the web Calculator; digits neutral, operators/equals accent,
// clear/back danger, scientific ghost — exercises every Button variant.
const KEY_LAYOUT: KeySpec[][] = [
  [
    { glyph: 'C', key: { type: 'clear' }, variant: 'danger' },
    { glyph: '⌫', key: { type: 'back' }, variant: 'danger' },
    { glyph: '%', key: { type: 'unary', value: 'pct' }, variant: 'ghost' },
    { glyph: '÷', key: { type: 'op', value: '/' }, variant: 'primary' },
  ],
  [
    { glyph: '7', key: { type: 'digit', value: '7' }, variant: 'secondary' },
    { glyph: '8', key: { type: 'digit', value: '8' }, variant: 'secondary' },
    { glyph: '9', key: { type: 'digit', value: '9' }, variant: 'secondary' },
    { glyph: '×', key: { type: 'op', value: '*' }, variant: 'primary' },
  ],
  [
    { glyph: '4', key: { type: 'digit', value: '4' }, variant: 'secondary' },
    { glyph: '5', key: { type: 'digit', value: '5' }, variant: 'secondary' },
    { glyph: '6', key: { type: 'digit', value: '6' }, variant: 'secondary' },
    { glyph: '−', key: { type: 'op', value: '-' }, variant: 'primary' },
  ],
  [
    { glyph: '1', key: { type: 'digit', value: '1' }, variant: 'secondary' },
    { glyph: '2', key: { type: 'digit', value: '2' }, variant: 'secondary' },
    { glyph: '3', key: { type: 'digit', value: '3' }, variant: 'secondary' },
    { glyph: '+', key: { type: 'op', value: '+' }, variant: 'primary' },
  ],
  [
    { glyph: '√', key: { type: 'unary', value: 'sqrt' }, variant: 'ghost' },
    { glyph: '0', key: { type: 'digit', value: '0' }, variant: 'secondary' },
    { glyph: '.', key: { type: 'dot' }, variant: 'secondary' },
    { glyph: '=', key: { type: 'equals' }, variant: 'primary' },
  ],
];

/** Basic mode: today's keypad, unchanged (AC-91). */
function BasicKeypad() {
  const [state, dispatch] = useReducer(applyKey, initialCalcState);
  const styles = useStyles();
  return (
    <View style={styles.basic}>
      <Text style={styles.display} numberOfLines={1} adjustsFontSizeToFit>
        {state.display}
      </Text>
      <View style={styles.grid}>
        {KEY_LAYOUT.map((row, r) => (
          <View key={r} style={styles.row}>
            {row.map((spec, c) => (
              <View key={c} style={styles.cell}>
                <Button
                  variant={spec.variant}
                  label={spec.glyph}
                  onPress={() => dispatch(spec.key)}
                  fullWidth
                />
              </View>
            ))}
          </View>
        ))}
      </View>
    </View>
  );
}

/**
 * Scientific mode (F-22, AC-92): typed line on the SDK engine, function keys, DEG/RAD,
 * variables and a history that can be re-used and edited and survives a restart (AC-90).
 * M-34 brings it level with the web page: Real / a+bi / r∠θ (AC-164), the More keys
 * (AC-165) and the Tools panel (AC-166).
 */
function ScientificPanel({
  state,
  onChange,
  onSendToGraph,
  onSendPlot,
  onSendOde,
}: {
  state: ScientificState;
  onChange: (next: ScientificState) => void;
  onSendToGraph: (fit: FitData) => void;
  onSendPlot: (plot: GraphStatPlot) => void;
  onSendOde: (ode: OdeData) => void;
}) {
  const t = useTheme();
  const styles = useStyles();
  const [input, setInput] = useState('');
  const [selection, setSelection] = useState({ start: 0, end: 0 });
  // Set only right after an insert, so the cursor lands after the inserted text.
  const [forcedSelection, setForcedSelection] = useState<{ start: number; end: number } | undefined>();
  const scrollRef = useRef<ScrollView>(null);
  const [page, setPage] = useState<KeyPage>('functions');
  const { height: windowHeight } = useWindowDimensions();

  function insert(text: string) {
    const r = insertAtCursor(input, selection.start, selection.end, text);
    setInput(r.text);
    const sel = { start: r.cursor, end: r.cursor };
    setSelection(sel);
    setForcedSelection(sel);
  }

  function edit(text: string) {
    setInput(text);
    const sel = { start: text.length, end: text.length };
    setSelection(sel);
    setForcedSelection(sel);
  }

  function submit() {
    if (input.trim() === '') return;
    onChange(runScientificLine(state, input));
    setInput('');
    setSelection({ start: 0, end: 0 });
    setForcedSelection(undefined);
  }

  const variables = scientificVariables(state.session);

  const modeRows = (
    <>
      <View style={styles.row} accessibilityLabel="Number mode">
        {NUMBER_MODES.map((m) => (
          <View key={m.mode} style={styles.cell}>
            <Button
              dense
              variant={numberModeOf(state) === m.mode ? 'primary' : 'secondary'}
              label={m.label}
              onPress={() => onChange(withNumberMode(state, m.mode))}
              fullWidth
            />
          </View>
        ))}
        {/* Exact answers (M-35, AC-168): 1/3, 2√2, 3π/4 instead of decimals. */}
        <View style={styles.cell}>
          <Button
            dense
            variant={state.session.exact ? 'primary' : 'secondary'}
            label={state.session.exact ? 'Exact' : 'Decimal'}
            onPress={() => onChange(setScientificExact(state, !state.session.exact))}
            fullWidth
          />
        </View>
      </View>

      <View style={styles.row}>
        {(['deg', 'rad'] as const).map((a) => (
          <View key={a} style={styles.narrowCell}>
            <Button
              dense
              variant={state.session.angle === a ? 'primary' : 'secondary'}
              label={a.toUpperCase()}
              onPress={() => onChange(setScientificAngle(state, a))}
              fullWidth
            />
          </View>
        ))}
        <View style={styles.wideCell}>
          <Button dense variant="ghost" label="Clear list" onPress={() => onChange(clearScientificHistory(state))} fullWidth />
        </View>
        <View style={styles.wideCell}>
          <Button dense variant="ghost" label="Clear vars" onPress={() => onChange(clearScientificMemory(state))} fullWidth />
        </View>
      </View>
    </>
  );

  // One page that scrolls (fix item 44): the history has its own fixed height instead of
  // the leftover strip, and the Tools page sits below the mode rows instead of under them.
  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.sci} keyboardShouldPersistTaps="handled">
      <ScrollView
        ref={scrollRef}
        style={[styles.history, { height: historyHeight(windowHeight) }]}
        nestedScrollEnabled
        accessibilityLabel="History"
        onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: false })}
      >
        {state.history.length === 0 && (
          <Text style={styles.hint}>Type a line such as 2sin(30), a = 5 or f(x) = x^2 + 1.</Text>
        )}
        {state.history.map((e) => (
          <View key={e.id} style={styles.entry}>
            <Pressable accessibilityLabel={`Edit ${e.input}`} onPress={() => edit(e.input)}>
              <Text style={styles.entryInput} numberOfLines={3}>
                {e.input}
              </Text>
            </Pressable>
            <Pressable
              accessibilityLabel={e.value !== undefined ? `Insert ${e.value}` : e.output}
              disabled={e.value === undefined}
              onPress={() => e.value !== undefined && insert(e.value)}
            >
              {/* Lists and matrices wrap onto more lines rather than scroll sideways (AC-167). */}
              <Text style={e.ok ? styles.entryOutput : styles.entryError}>{e.output}</Text>
            </Pressable>
          </View>
        ))}
      </ScrollView>

      {variables.length > 0 && (
        <ScrollView horizontal style={styles.vars} contentContainerStyle={styles.varsContent} keyboardShouldPersistTaps="handled">
          {variables.map((v) => (
            <Pressable key={`${v.name}:${v.insert}`} style={styles.chip} onPress={() => insert(v.insert)}>
              <Text style={styles.chipText}>{v.text}</Text>
            </Pressable>
          ))}
        </ScrollView>
      )}

      <View style={styles.inputRow}>
        <TextInput
          value={input}
          onChangeText={(v) => {
            setInput(v);
            setForcedSelection(undefined);
          }}
          selection={forcedSelection}
          onSelectionChange={(ev) => {
            setSelection(ev.nativeEvent.selection);
            setForcedSelection(undefined);
          }}
          onSubmitEditing={submit}
          blurOnSubmit={false}
          returnKeyType="done"
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="Expression"
          placeholderTextColor={t.textMuted}
          accessibilityLabel="Expression"
          style={styles.input}
        />
        <View style={styles.equals}>
          <Button label="=" onPress={submit} />
        </View>
      </View>

      {modeRows}

      <View style={styles.row} accessibilityLabel="Key page">
        {KEY_PAGES.map((p) => (
          <View key={p.page} style={styles.cell}>
            <Button dense variant={page === p.page ? 'primary' : 'ghost'} label={p.label} onPress={() => setPage(p.page)} fullWidth />
          </View>
        ))}
      </View>

      {page === 'tools' ? (
        <ToolsPanel session={state.session} onSendToGraph={onSendToGraph} onSendPlot={onSendPlot} onSendOde={onSendOde} onInsert={insert} />
      ) : (
        <View style={styles.grid}>
          {keyRows(keysForPage(page)).map((row, r) => (
            <View key={r} style={styles.row}>
              {row.map((k) => (
                <Pressable
                  key={k.label}
                  accessibilityLabel={k.title}
                  style={styles.sciKey}
                  onPress={() => insert(k.insert)}
                >
                  <Text style={styles.sciKeyText} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
                    {k.label}
                  </Text>
                </Pressable>
              ))}
            </View>
          ))}
        </View>
      )}
    </ScrollView>
  );
}

export function CalculatorScreen() {
  const styles = useStyles();
  const [snapshot, setSnapshot] = useState(() => calculatorStore.get());

  useEffect(() => {
    let alive = true;
    calculatorStore.hydrate().then((s) => {
      if (alive) setSnapshot(s);
    });
    return () => {
      alive = false;
    };
  }, []);

  // The assistant can fill the graph or history while this screen sits in the stack.
  useFocusEffect(
    useCallback(() => {
      setSnapshot(calculatorStore.get());
    }, []),
  );

  function setMode(mode: CalculatorMode) {
    calculatorStore.setMode(mode);
    setSnapshot(calculatorStore.get());
  }

  function setScientific(next: ScientificState) {
    calculatorStore.setScientific(next);
    setSnapshot(calculatorStore.get());
  }

  function sendToGraph(fit: FitData) {
    calculatorStore.sendFit(fit);
    setSnapshot(calculatorStore.get());
  }

  function sendPlotToGraph(plot: GraphStatPlot) {
    calculatorStore.sendPlot(plot);
    setSnapshot(calculatorStore.get());
  }

  function sendOdeToGraph(ode: OdeData) {
    calculatorStore.sendOde(ode);
    setSnapshot(calculatorStore.get());
  }

  function setGraph(next: GraphState) {
    calculatorStore.setGraph(next);
    setSnapshot(calculatorStore.get());
  }

  // E15 (D-132): only the Graph tab may turn. Sideways, the graph fills the screen with the
  // formulas listed beside it; the header, tab bar and status bar step aside.
  const navigation = useNavigation();
  const focused = useIsFocused();
  useScreenOrientation(orientationFor(snapshot.mode, focused));
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const wide = focused && snapshot.mode === 'graph' && isLandscape(width, height);
  useLayoutEffect(() => {
    navigation.setOptions({ headerShown: !wide });
    setTabBarHidden('calculator', wide);
  }, [navigation, wide]);
  useEffect(() => () => setTabBarHidden('calculator', false), []);

  if (wide) {
    const layout = landscapeLayout(width, height, insets);
    return (
      <View
        style={[
          styles.wide,
          { paddingTop: insets.top + layout.pad, paddingBottom: insets.bottom + layout.pad, paddingLeft: insets.left + layout.pad, paddingRight: insets.right + layout.pad, gap: layout.pad },
        ]}
      >
        <StatusBar hidden />
        <GraphPanel graph={snapshot.graph} session={snapshot.scientific.session} onChange={setGraph} landscape={layout} />
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <View style={styles.row} accessibilityRole="tablist">
        {(['basic', 'scientific', 'graph'] as const).map((m) => (
          <View key={m} style={styles.cell}>
            <Button
              dense
              variant={snapshot.mode === m ? 'primary' : 'secondary'}
              label={m === 'basic' ? 'Basic' : m === 'scientific' ? 'Scientific' : 'Graph'}
              onPress={() => setMode(m)}
              fullWidth
            />
          </View>
        ))}
      </View>
      {/* Fix list 73: the panel shrinks above the keyboard and its ScrollView keeps the field you
          type in on screen. */}
      <KeyboardAvoidingScreen>
      {snapshot.mode === 'graph' ? (
        <GraphPanel graph={snapshot.graph} session={snapshot.scientific.session} onChange={setGraph} />
      ) : snapshot.mode === 'scientific' ? (
        <ScientificPanel state={snapshot.scientific} onChange={setScientific} onSendToGraph={sendToGraph} onSendPlot={sendPlotToGraph} onSendOde={sendOdeToGraph} />
      ) : (
        <BasicKeypad />
      )}
      </KeyboardAvoidingScreen>
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  container: {
    flex: 1,
    backgroundColor: t.surfacePrimary,
    paddingHorizontal: t.spaceLg,
    paddingTop: t.spaceLg,
    gap: 8,
  },
  wide: { flex: 1, flexDirection: 'row', backgroundColor: t.surfacePrimary },
  basic: { flex: 1, justifyContent: 'flex-end', paddingBottom: t.spaceLg },
  display: {
    color: t.textPrimary,
    fontSize: 48,
    fontWeight: t.fontWeightSemibold as TextStyle['fontWeight'],
    textAlign: 'right',
    paddingVertical: t.spaceXl,
  },
  grid: { gap: 8 },
  row: { flexDirection: 'row', gap: 8 },
  cell: { flex: 1 },
  // DEG / RAD are short; the room goes to the two Clear labels so they stay whole (item 45).
  narrowCell: { flex: 0.7 },
  wideCell: { flex: 1.3 },
  page: { flex: 1 },
  sci: { gap: 8, paddingBottom: t.spaceLg },
  history: {
    flexGrow: 0,
    backgroundColor: t.surfaceSecondary,
    borderRadius: t.radMd,
    padding: t.spaceMd,
  },
  hint: { color: t.textMuted, fontSize: t.fontSizeSm },
  entry: {
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: t.borderDefault,
  },
  entryInput: { color: t.textSecondary, fontSize: t.fontSizeSm, fontFamily: 'monospace' },
  entryOutput: { color: t.textPrimary, fontSize: t.fontSizeMd, textAlign: 'right', fontFamily: 'monospace' },
  entryError: { color: t.error, fontSize: t.fontSizeSm, textAlign: 'right' },
  vars: { flexGrow: 0 },
  varsContent: { gap: 6 },
  chip: {
    backgroundColor: t.surfaceTertiary,
    borderRadius: t.radMd,
    paddingHorizontal: t.spaceMd,
    paddingVertical: 4,
  },
  chipText: { color: t.textPrimary, fontSize: t.fontSizeSm, fontFamily: 'monospace' },
  inputRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  input: {
    flex: 1,
    backgroundColor: t.surfaceTertiary,
    color: t.textPrimary,
    fontSize: t.fontSizeMd,
    fontFamily: 'monospace',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.borderDefault,
    borderRadius: t.radMd,
    paddingHorizontal: t.spaceMd,
    paddingVertical: t.spaceSm,
  },
  equals: { width: 56 },
  sciKey: {
    flex: 1,
    minWidth: 0,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    backgroundColor: t.surfaceTertiary,
    borderRadius: t.radMd,
  },
  sciKeyText: { color: t.textPrimary, fontSize: t.fontSizeSm },
}));
