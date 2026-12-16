import { useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  MATRIX_OPS,
  REGRESSION_FORMS,
  REGRESSION_KINDS,
  runCalculus,
  runMatrixOp,
  runAmortization,
  runCashFlow,
  runNumberFacts,
  runOde,
  runTvm,
  TVM_FIELDS,
  formatReal,
  runOneVar,
  runPolyRoots,
  runRegression,
  runSolve,
  runTwoVar,
  runStatsTool,
  runUnitConvert,
  STATS_TOOLS,
  units,
  type CalculusOp,
  type FitData,
  type MathSession,
  type MatrixOp,
  type OdeData,
  type TvmField,
  type GraphStatPlot,
  type RegressionKind,
  type StatsData,
  type StatsToolId,
  type ToolResult,
} from '@forge/sdk';
import { makeStyles } from '../../theme/makeStyles.ts';
import { useTheme } from '../../theme/useTheme.ts';
import { Button } from '../ui/Button.tsx';
import { resizeCells, setCell, type Cells } from '../../state/calculatorTools.ts';

type Tool = 'lists' | 'stats' | 'matrices' | 'solver' | 'calculus' | 'ode' | 'finance' | 'numbers' | 'units';

const TOOLS: { tool: Tool; label: string }[] = [
  { tool: 'lists', label: 'Lists' },
  { tool: 'stats', label: 'Stats' },
  { tool: 'matrices', label: 'Matrices' },
  { tool: 'solver', label: 'Solver' },
  { tool: 'calculus', label: 'Calculus' },
  { tool: 'ode', label: 'ODE' },
  { tool: 'finance', label: 'Finance' },
  { tool: 'numbers', label: 'Numbers' },
  { tool: 'units', label: 'Units' },
];

interface ToolsPanelProps {
  session: MathSession;
  /** Puts a fitted curve and its points on the graph and opens graph mode (AC-166). */
  onSendToGraph: (fit: FitData) => void;
  /** Puts text into the calculator's input line (the Units tool's conversion, AC-190). */
  onInsert?: (text: string) => void;
  /** Puts a histogram or box plot on the graph and opens graph mode (AC-198). */
  onSendPlot?: (plot: GraphStatPlot) => void;
  /** Puts an ODE's slope field and solution on the graph (AC-239). */
  onSendOde?: (ode: OdeData) => void;
}

/**
 * The phone's Tools (M-34, AC-166): the same five tools as the web page, on the same SDK
 * functions (math/tools.ts), so a result here matches the web. Fields take expressions and
 * the scientific session's variables.
 */
export function ToolsPanel({ session, onSendToGraph, onInsert, onSendPlot, onSendOde }: ToolsPanelProps) {
  const styles = useStyles();
  const [tool, setTool] = useState<Tool>('lists');
  return (
    // Part of the Scientific page's one scroll (fix item 44), below the mode rows, so results
    // never draw under them; it no longer scrolls on its own in a leftover strip.
    <View style={styles.panel}>
      <Chips
        label="Tool"
        options={TOOLS.map((t) => ({ value: t.tool, label: t.label }))}
        value={tool}
        onChange={setTool}
      />
      {tool === 'lists' && <ListsTool session={session} onSendToGraph={onSendToGraph} />}
      {tool === 'stats' && <StatsTool session={session} {...(onSendPlot ? { onSendPlot } : {})} />}
      {tool === 'matrices' && <MatrixTool session={session} />}
      {tool === 'solver' && <SolverTool session={session} />}
      {tool === 'calculus' && <CalculusTool session={session} />}
      {tool === 'ode' && <OdeTool session={session} {...(onSendOde ? { onSendOde } : {})} />}
      {tool === 'finance' && <FinanceTool session={session} />}
      {tool === 'numbers' && <NumbersTool session={session} />}
      {tool === 'units' && <UnitsTool session={session} {...(onInsert ? { onInsert } : {})} />}
    </View>
  );
}

function Chips<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  const styles = useStyles();
  return (
    <View accessibilityLabel={label} style={styles.chips}>
      {options.map((o) => (
        <Pressable
          key={o.value}
          accessibilityRole="button"
          accessibilityState={{ selected: o.value === value }}
          onPress={() => onChange(o.value)}
          style={[styles.chip, o.value === value && styles.chipOn]}
        >
          <Text style={[styles.chipText, o.value === value && styles.chipTextOn]}>{o.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function Rows({ result, label }: { result: ToolResult<unknown> | null; label: string }) {
  const styles = useStyles();
  if (!result) return null;
  if (!result.ok) {
    return (
      <Text accessibilityRole="alert" style={styles.error}>
        {result.error}
      </Text>
    );
  }
  return (
    <View accessibilityLabel={label} style={styles.rows}>
      {result.rows.map((r, i) => (
        <View key={`${r.label}:${i}`} style={styles.resultRow}>
          <Text style={styles.rowLabel}>{r.label}</Text>
          <Text selectable style={styles.rowValue}>
            {r.value}
          </Text>
        </View>
      ))}
    </View>
  );
}

function Field({
  label,
  value,
  onChange,
  placeholder,
  multiline,
  style,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  multiline?: boolean;
  style?: object;
}) {
  const t = useTheme();
  const styles = useStyles();
  return (
    <View style={[styles.field, style]}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={t.textMuted}
        autoCapitalize="none"
        autoCorrect={false}
        multiline={multiline}
        style={[styles.input, multiline && styles.inputTall]}
      />
    </View>
  );
}

function Actions({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return <View style={styles.actions}>{children}</View>;
}

function Action({ label, onPress, variant = 'secondary' }: { label: string; onPress: () => void; variant?: 'primary' | 'secondary' }) {
  const styles = useStyles();
  return (
    <View style={styles.action}>
      <Button variant={variant} label={label} onPress={onPress} fullWidth />
    </View>
  );
}

// --- Lists, statistics and regressions ---

const capital = (s: string) => s[0]!.toUpperCase() + s.slice(1);

function ListsTool({ session, onSendToGraph }: ToolsPanelProps) {
  const styles = useStyles();
  const [xs, setXs] = useState('');
  const [ys, setYs] = useState('');
  const [kind, setKind] = useState<RegressionKind>('linear');
  const [result, setResult] = useState<ToolResult<FitData> | null>(null);
  return (
    <View style={styles.tool}>
      <View style={styles.pair}>
        <Field label="X list" value={xs} onChange={setXs} placeholder="1, 2, 3" multiline style={styles.half} />
        <Field label="Y list" value={ys} onChange={setYs} placeholder="1, 2, 3" multiline style={styles.half} />
      </View>
      <Actions>
        <Action label="1-var stats" onPress={() => setResult(runOneVar(xs, session))} />
        <Action label="2-var stats" onPress={() => setResult(runTwoVar(xs, ys, session))} />
      </Actions>
      <Text style={styles.fieldLabel}>Regression: {REGRESSION_FORMS[kind]}</Text>
      <Chips
        label="Regression"
        options={REGRESSION_KINDS.map((k) => ({ value: k, label: capital(k) }))}
        value={kind}
        onChange={setKind}
      />
      <Actions>
        <Action label="Fit" onPress={() => setResult(runRegression(kind, xs, ys, session))} />
        {result?.ok && result.data ? (
          <Action label="Send to graph" variant="primary" onPress={() => onSendToGraph(result.data!)} />
        ) : null}
      </Actions>
      <Rows result={result} label="Statistics" />
    </View>
  );
}

// --- Stats (M-39, AC-197): the web page's Stats tool on the same SDK runner ---

const STATS_GROUPS = ['Describe', 'Tests', 'Intervals', 'Plots'] as const;

function StatsTool({ session, onSendPlot }: { session: MathSession; onSendPlot?: (plot: GraphStatPlot) => void }) {
  const styles = useStyles();
  const [group, setGroup] = useState<(typeof STATS_GROUPS)[number]>('Tests');
  const [id, setId] = useState<StatsToolId>('ttest');
  const [values, setValues] = useState<Record<string, string>>({});
  const [result, setResult] = useState<ToolResult<StatsData> | null>(null);
  const tool = STATS_TOOLS.find((t) => t.id === id)!;
  const value = (key: string, initial: string) => values[key] ?? initial;
  const set = (key: string) => (v: string) => setValues((old) => ({ ...old, [key]: v }));
  const choose = (next: StatsToolId) => {
    setId(next);
    setResult(null);
  };

  function run() {
    const typed: Record<string, string> = {};
    for (const f of tool.fields) typed[f.key] = value(f.key, f.initial);
    setResult(runStatsTool(id, typed, session));
  }

  const plot = result?.ok ? result.data?.plot : undefined;
  return (
    <View style={styles.tool}>
      <Chips
        label="Stats group"
        options={STATS_GROUPS.map((g) => ({ value: g, label: g }))}
        value={group}
        onChange={(g) => {
          setGroup(g);
          choose(STATS_TOOLS.find((t) => t.group === g)!.id);
        }}
      />
      <Chips
        label="Statistic"
        options={STATS_TOOLS.filter((t) => t.group === group).map((t) => ({ value: t.id, label: t.label }))}
        value={id}
        onChange={choose}
      />
      {tool.fields.map((f) =>
        f.type === 'choice' ? (
          <View key={f.key}>
            <Text style={styles.fieldLabel}>{f.label}</Text>
            <Chips label={f.label} options={f.options!.map((o) => ({ value: o.value, label: o.label }))} value={value(f.key, f.initial)} onChange={set(f.key)} />
          </View>
        ) : (
          <Field
            key={f.key}
            label={f.label}
            value={value(f.key, f.initial)}
            onChange={set(f.key)}
            {...(f.type === 'number' ? {} : { multiline: true, placeholder: f.type === 'rows' ? 'one list per line' : '1, 2, 3' })}
          />
        ),
      )}
      <Actions>
        <Action label={tool.group === 'Plots' ? 'Draw' : 'Run'} onPress={run} />
        {plot && onSendPlot ? <Action label="Send to graph" variant="primary" onPress={() => onSendPlot(plot)} /> : null}
      </Actions>
      <Rows result={result} label="Stats result" />
    </View>
  );
}

// --- Matrices ---

function Stepper({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  const styles = useStyles();
  return (
    <View style={styles.stepper}>
      <Pressable accessibilityLabel={`Fewer ${label}`} onPress={() => onChange(value - 1)} style={styles.stepBtn}>
        <Text style={styles.chipText}>−</Text>
      </Pressable>
      <Text style={styles.stepText}>{value}</Text>
      <Pressable accessibilityLabel={`More ${label}`} onPress={() => onChange(value + 1)} style={styles.stepBtn}>
        <Text style={styles.chipText}>+</Text>
      </Pressable>
    </View>
  );
}

function MatrixEditor({ name, cells, onChange }: { name: string; cells: Cells; onChange: (c: Cells) => void }) {
  const t = useTheme();
  const styles = useStyles();
  const rows = cells.length;
  const cols = cells[0]?.length ?? 1;
  return (
    <View style={styles.tool}>
      <View style={styles.matrixHead}>
        <Text style={styles.matrixName}>{name}</Text>
        <Stepper label={`${name} rows`} value={rows} onChange={(r) => onChange(resizeCells(cells, r, cols))} />
        <Text style={styles.fieldLabel}>×</Text>
        <Stepper label={`${name} columns`} value={cols} onChange={(c) => onChange(resizeCells(cells, rows, c))} />
      </View>
      {/* A wide matrix scrolls inside its own box; the page never scrolls sideways. */}
      <ScrollView horizontal keyboardShouldPersistTaps="handled">
        <View style={styles.grid}>
          {cells.map((row, i) => (
            <View key={i} style={styles.gridRow}>
              {row.map((v, j) => (
                <TextInput
                  key={j}
                  accessibilityLabel={`${name} row ${i + 1} column ${j + 1}`}
                  value={v}
                  placeholder="0"
                  placeholderTextColor={t.textMuted}
                  keyboardType="numbers-and-punctuation"
                  onChangeText={(text) => onChange(setCell(cells, i, j, text))}
                  style={[styles.input, styles.cell]}
                />
              ))}
            </View>
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

function MatrixTool({ session }: { session: MathSession }) {
  const styles = useStyles();
  const [a, setA] = useState<Cells>(() => resizeCells([], 2, 2));
  const [b, setB] = useState<Cells>(() => resizeCells([], 2, 2));
  const [k, setK] = useState('2');
  const [result, setResult] = useState<ToolResult<unknown> | null>(null);
  const [last, setLast] = useState<MatrixOp | null>(null);
  return (
    <View style={styles.tool}>
      <MatrixEditor name="A" cells={a} onChange={setA} />
      <MatrixEditor name="B" cells={b} onChange={setB} />
      <Text style={styles.hint}>For Solve Ax = b, b is the first column of B. Blank cells count as 0.</Text>
      <Field label="k (for k × A)" value={k} onChange={setK} />
      <View style={styles.chips}>
        {MATRIX_OPS.map((o) => (
          <Pressable
            key={o.op}
            accessibilityRole="button"
            onPress={() => {
              setLast(o.op);
              setResult(runMatrixOp(o.op, a, b, k, session));
            }}
            style={[styles.chip, last === o.op && styles.chipOn]}
          >
            <Text style={[styles.chipText, last === o.op && styles.chipTextOn]}>{o.label}</Text>
          </Pressable>
        ))}
      </View>
      <Rows result={result} label="Matrix result" />
    </View>
  );
}

// --- Solver ---

function SolverTool({ session }: { session: MathSession }) {
  const styles = useStyles();
  const [expr, setExpr] = useState('');
  const [guess, setGuess] = useState('');
  const [lo, setLo] = useState('');
  const [hi, setHi] = useState('');
  const [coefs, setCoefs] = useState('');
  const [result, setResult] = useState<ToolResult<unknown> | null>(null);
  return (
    <View style={styles.tool}>
      <Field label="Equation in x" value={expr} onChange={setExpr} placeholder="x^3 - 2x = 1" />
      <View style={styles.pair}>
        <Field label="Guess" value={guess} onChange={setGuess} placeholder="0" style={styles.third} />
        <Field label="From" value={lo} onChange={setLo} style={styles.third} />
        <Field label="To" value={hi} onChange={setHi} style={styles.third} />
      </View>
      <Actions>
        <Action label="Solve" onPress={() => setResult(runSolve(expr, guess, lo, hi, session))} />
      </Actions>
      <Field
        label="Polynomial coefficients, highest power first"
        value={coefs}
        onChange={setCoefs}
        placeholder="1, 0, -2, 1"
      />
      <Actions>
        <Action label="Roots" onPress={() => setResult(runPolyRoots(coefs, session))} />
      </Actions>
      <Rows result={result} label="Solutions" />
    </View>
  );
}

// --- Calculus ---

const CALCULUS: { op: CalculusOp; label: string; variable: string; a: string; b?: string }[] = [
  { op: 'derivative', label: 'f′(x)', variable: 'x', a: 'At x' },
  { op: 'integral', label: '∫ f dx', variable: 'x', a: 'From', b: 'To' },
  { op: 'sum', label: 'Sum Σ', variable: 'k', a: 'k from', b: 'to' },
  { op: 'product', label: 'Product Π', variable: 'k', a: 'k from', b: 'to' },
];

function CalculusTool({ session }: { session: MathSession }) {
  const styles = useStyles();
  const [op, setOp] = useState<CalculusOp>('derivative');
  const [expr, setExpr] = useState('');
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const [result, setResult] = useState<ToolResult<unknown> | null>(null);
  const spec = CALCULUS.find((c) => c.op === op)!;
  return (
    <View style={styles.tool}>
      <Chips
        label="Calculus tool"
        options={CALCULUS.map((c) => ({ value: c.op, label: c.label }))}
        value={op}
        onChange={(v) => {
          setOp(v);
          setResult(null);
        }}
      />
      <Field
        label={`Expression in ${spec.variable}`}
        value={expr}
        onChange={setExpr}
        placeholder={spec.variable === 'k' ? '1/k^2' : 'sin(x)^2'}
      />
      <View style={styles.pair}>
        <Field label={spec.a} value={a} onChange={setA} style={styles.half} />
        {spec.b ? <Field label={spec.b} value={b} onChange={setB} style={styles.half} /> : null}
      </View>
      <Actions>
        <Action label="Calculate" onPress={() => setResult(runCalculus(op, expr, a, b, session))} />
      </Actions>
      <Rows result={result} label="Calculus result" />
    </View>
  );
}

// --- Differential equations (M-41, AC-239): the same SDK solver as the web page ---

function OdeTool({ session, onSendOde }: { session: MathSession; onSendOde?: (ode: OdeData) => void }) {
  const styles = useStyles();
  const [f, setF] = useState('');
  const [x0, setX0] = useState('0');
  const [y0, setY0] = useState('1');
  const [x1, setX1] = useState('1');
  const [steps, setSteps] = useState('10');
  const [result, setResult] = useState<ToolResult<OdeData> | null>(null);
  const data = result?.ok ? result.data : undefined;
  return (
    <View style={styles.tool}>
      <Field label="y′ = f(x, y)" value={f} onChange={setF} placeholder="x - y" />
      <View style={styles.pair}>
        <Field label="x0" value={x0} onChange={setX0} style={styles.half} />
        <Field label="y0 = y(x0)" value={y0} onChange={setY0} style={styles.half} />
      </View>
      <View style={styles.pair}>
        <Field label="to x1" value={x1} onChange={setX1} style={styles.half} />
        <Field label="Steps" value={steps} onChange={setSteps} style={styles.half} />
      </View>
      <Actions>
        <Action label="Solve" onPress={() => setResult(runOde(f, x0, y0, x1, steps, session))} />
        {data && onSendOde ? <Action label="Send to graph" variant="primary" onPress={() => onSendOde(data)} /> : null}
      </Actions>
      <Rows result={result} label="ODE table" />
    </View>
  );
}

// --- Finance (M-43, AC-251): the same SDK runners as the web page ---

type FinanceMode = 'tvm' | 'cash' | 'amort';

function FinanceTool({ session }: { session: MathSession }) {
  const styles = useStyles();
  const [mode, setMode] = useState<FinanceMode>('tvm');
  const [tvm, setTvm] = useState<Record<TvmField, string>>({ n: '', i: '', pv: '', pmt: '', fv: '0' });
  const [py, setPy] = useState('12');
  const [cy, setCy] = useState('');
  const [timing, setTiming] = useState<'end' | 'begin'>('end');
  const [rate, setRate] = useState('');
  const [cf0, setCf0] = useState('');
  const [flows, setFlows] = useState('');
  const [from, setFrom] = useState('1');
  const [to, setTo] = useState('12');
  const [result, setResult] = useState<ToolResult<unknown> | null>(null);
  const [table, setTable] = useState<ToolResult<unknown> | null>(null);
  const begin = timing === 'begin';
  const set = (f: TvmField) => (v: string) => setTvm((t) => ({ ...t, [f]: v }));
  const common = (
    <>
      <View style={styles.pair}>
        <Field label="P/Y" value={py} onChange={setPy} placeholder="1" style={styles.half} />
        <Field label="C/Y" value={cy} onChange={setCy} placeholder="= P/Y" style={styles.half} />
      </View>
      <Chips
        label="Payments"
        options={[
          { value: 'end', label: 'At the end' },
          { value: 'begin', label: 'At the beginning' },
        ]}
        value={timing}
        onChange={setTiming}
      />
    </>
  );
  function go() {
    setTable(null);
    if (mode === 'tvm') {
      const r = runTvm(tvm, py, cy, begin, session);
      setResult(r);
      if (r.ok && r.data) {
        const { field, value } = r.data;
        setTvm((t) => ({ ...t, [field]: String(Number(value.toPrecision(12))) }));
      }
    } else if (mode === 'cash') setResult(runCashFlow(rate, cf0, flows, session));
    else {
      const r = runAmortization(tvm.i, tvm.pv, tvm.pmt, from, to, py, cy, begin, session);
      setResult(r);
      if (r.ok && r.data) {
        setTable({
          ok: true,
          rows: r.data.rows.map((x) => ({
            label: `#${x.k}`,
            value: `int ${formatReal(x.interest, 8)}  prn ${formatReal(x.principal, 8)}  bal ${formatReal(x.balance, 8)}`,
          })),
        });
      }
    }
  }
  return (
    <View style={styles.tool}>
      <Chips
        label="Finance tool"
        options={[
          { value: 'tvm', label: 'TVM' },
          { value: 'cash', label: 'Cash flows' },
          { value: 'amort', label: 'Amortization' },
        ]}
        value={mode}
        onChange={(v) => {
          setMode(v);
          setResult(null);
          setTable(null);
        }}
      />
      {mode === 'tvm' ? (
        <>
          <Text style={styles.hint}>Leave one field blank to solve it. Money paid out is negative.</Text>
          <View style={styles.pair}>
            {TVM_FIELDS.slice(0, 3).map(({ field, label }) => (
              <Field key={field} label={label} value={tvm[field]} onChange={set(field)} style={styles.third} />
            ))}
          </View>
          <View style={styles.pair}>
            {TVM_FIELDS.slice(3).map(({ field, label }) => (
              <Field key={field} label={label} value={tvm[field]} onChange={set(field)} style={styles.half} />
            ))}
          </View>
          {common}
        </>
      ) : mode === 'cash' ? (
        <>
          <View style={styles.pair}>
            <Field label="Rate % per period" value={rate} onChange={setRate} placeholder="8" style={styles.half} />
            <Field label="CF0" value={cf0} onChange={setCf0} placeholder="-10000" style={styles.half} />
          </View>
          <Field label="Later flows" value={flows} onChange={setFlows} placeholder="3000, 4200, 6800" multiline />
        </>
      ) : (
        <>
          <View style={styles.pair}>
            <Field label="I%" value={tvm.i} onChange={set('i')} style={styles.third} />
            <Field label="PV" value={tvm.pv} onChange={set('pv')} style={styles.third} />
            <Field label="PMT" value={tvm.pmt} onChange={set('pmt')} style={styles.third} />
          </View>
          <View style={styles.pair}>
            <Field label="From payment" value={from} onChange={setFrom} style={styles.half} />
            <Field label="To payment" value={to} onChange={setTo} style={styles.half} />
          </View>
          {common}
        </>
      )}
      <Actions>
        <Action label={mode === 'tvm' ? 'Solve' : mode === 'cash' ? 'NPV and IRR' : 'Table'} onPress={go} />
      </Actions>
      <Rows result={result} label="Finance result" />
      <Rows result={table} label="Amortization table" />
    </View>
  );
}

// --- Number tools ---

function NumbersTool({ session }: { session: MathSession }) {
  const styles = useStyles();
  const [text, setText] = useState('');
  const [result, setResult] = useState<ToolResult<unknown> | null>(null);
  return (
    <View style={styles.tool}>
      <Field label="Number or expression" value={text} onChange={setText} placeholder="0.75, 360 or 0xFF" />
      <Actions>
        <Action label="Convert" onPress={() => setResult(runNumberFacts(text, session))} />
      </Actions>
      <Text style={styles.hint}>
        Shows the fraction, bases 2, 8 and 16, and prime factors. gcd, lcm, mod, nCr, nPr and rand are on the More keys.
      </Text>
      <Rows result={result} label="Number facts" />
    </View>
  );
}

// --- Units (M-38, AC-190): the same SDK conversion as the web page ---

const UNIT_CATEGORIES = Object.keys(units.UNIT_PICKER);

function UnitsTool({ session, onInsert }: { session: MathSession; onInsert?: (text: string) => void }) {
  const styles = useStyles();
  const [category, setCategory] = useState(UNIT_CATEGORIES[0]!);
  const choices = units.UNIT_PICKER[category] ?? [];
  const [from, setFrom] = useState(choices[0] ?? '');
  const [to, setTo] = useState(choices[1] ?? '');
  const [value, setValue] = useState('1');
  const [result, setResult] = useState<ToolResult<{ line: string }> | null>(null);
  const pick = (c: string) => {
    const list = units.UNIT_PICKER[c] ?? [];
    setCategory(c);
    setFrom(list[0] ?? '');
    setTo(list[1] ?? '');
    setResult(null);
  };
  const options = choices.map((u) => ({ value: u, label: u }));
  const line = result?.ok ? result.data?.line : undefined;
  return (
    <View style={styles.tool}>
      <Chips label="Unit category" options={UNIT_CATEGORIES.map((c) => ({ value: c, label: c }))} value={category} onChange={pick} />
      <Field label="Value" value={value} onChange={setValue} placeholder="60" />
      <Text style={styles.fieldLabel}>From</Text>
      <Chips label="From" options={options} value={from} onChange={setFrom} />
      <Text style={styles.fieldLabel}>To</Text>
      <Chips label="To" options={options} value={to} onChange={setTo} />
      <Actions>
        <Action label="Convert" onPress={() => setResult(runUnitConvert(value, from, to, session))} />
        {line && onInsert ? <Action label="Put in the line" onPress={() => onInsert(line)} /> : null}
      </Actions>
      <Text style={styles.hint}>Units also work on the line: 60 mph to km/h, 3 ft + 2 in. Constants start with _ (_c, _h, _G).</Text>
      <Rows result={result} label="Unit conversion" />
    </View>
  );
}

const useStyles = makeStyles((t) => ({
  panel: { gap: 8, paddingBottom: t.spaceLg },
  tool: { gap: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: {
    backgroundColor: t.surfaceTertiary,
    borderRadius: t.radMd,
    paddingHorizontal: t.spaceMd,
    paddingVertical: 6,
  },
  chipOn: { backgroundColor: t.accent },
  chipText: { color: t.textPrimary, fontSize: t.fontSizeSm },
  chipTextOn: { color: t.onAccent },
  pair: { flexDirection: 'row', gap: 8 },
  half: { flex: 1 },
  third: { flex: 1 },
  field: { gap: 2 },
  fieldLabel: { color: t.textSecondary, fontSize: t.fontSizeSm },
  input: {
    backgroundColor: t.surfaceTertiary,
    color: t.textPrimary,
    fontSize: t.fontSizeSm,
    fontFamily: 'monospace',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: t.borderDefault,
    borderRadius: t.radMd,
    paddingHorizontal: t.spaceSm,
    paddingVertical: 6,
  },
  inputTall: { minHeight: 72, textAlignVertical: 'top' },
  actions: { flexDirection: 'row', gap: 8 },
  action: { flex: 1 },
  hint: { color: t.textMuted, fontSize: t.fontSizeSm },
  error: { color: t.error, fontSize: t.fontSizeSm },
  rows: {
    backgroundColor: t.surfaceSecondary,
    borderRadius: t.radMd,
    padding: t.spaceMd,
    gap: 4,
  },
  resultRow: { flexDirection: 'row', gap: 12 },
  rowLabel: { color: t.textSecondary, fontSize: t.fontSizeSm, fontFamily: 'monospace', minWidth: 72 },
  rowValue: { color: t.textPrimary, fontSize: t.fontSizeSm, fontFamily: 'monospace', flex: 1, flexWrap: 'wrap' },
  matrixHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  matrixName: { color: t.textPrimary, fontSize: t.fontSizeMd, fontWeight: '600' },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  stepBtn: {
    backgroundColor: t.surfaceTertiary,
    borderRadius: t.radMd,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  stepText: { color: t.textPrimary, fontSize: t.fontSizeSm, minWidth: 16, textAlign: 'center' },
  grid: { gap: 4 },
  gridRow: { flexDirection: 'row', gap: 4 },
  cell: { width: 56, textAlign: 'center' },
}));
