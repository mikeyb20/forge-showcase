import { useState, type ReactNode } from 'react';
import {
  formatReal,
  MATRIX_MAX,
  MATRIX_OPS,
  REGRESSION_FORMS,
  REGRESSION_KINDS,
  runCalculus,
  runMatrixOp,
  runAmortization,
  runCashFlow,
  runNumberFacts,
  runOde,
  runOneVar,
  runPolyRoots,
  runRegression,
  runSolve,
  runTvm,
  TVM_FIELDS,
  runTwoVar,
  runStatsTool,
  runUnitConvert,
  STATS_TOOLS,
  units,
  type CalculusOp,
  type FitData,
  type MathSession,
  type MatrixOp,
  type AmortData,
  type TvmField,
  type OdeData,
  type GraphStatPlot,
  type RegressionKind,
  type StatsData,
  type StatsToolId,
  type ToolResult,
} from '@forge/sdk';
import { Card } from '../ui/Card.tsx';
import { Button } from '../ui/Button.tsx';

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

const fieldClass =
  'w-full min-w-0 bg-surface-tertiary border border-border-default rounded-md px-2 py-1 font-mono text-sm text-text-primary placeholder:text-text-muted focus:outline-none focus:border-border-focus';
const labelClass = 'block text-xs text-text-secondary';

interface ToolsPanelProps {
  session: MathSession;
  /** Puts a fitted curve and its points on the graph and opens graph mode (AC-101). */
  onSendToGraph: (fit: FitData) => void;
  /** Puts text into the calculator's input line (the Units tool's conversion, AC-190). */
  onInsert?: (text: string) => void;
  /** Puts a histogram or box plot on the graph and opens graph mode (AC-198). */
  onSendPlot?: (plot: GraphStatPlot) => void;
  /** Puts an ODE's slope field and solution on the graph and opens graph mode (AC-239). */
  onSendOde?: (ode: OdeData) => void;
}

/**
 * The scientific-mode Tools (M-30, F-24): lists and regressions, matrices, solver, calculus
 * and number tools. All maths runs in @forge/sdk (math/tools.ts); this only collects the typed
 * text and shows the rows. Fields accept expressions and the scientific session's variables.
 */
export function ToolsPanel({ session, onSendToGraph, onInsert, onSendPlot, onSendOde }: ToolsPanelProps) {
  const [tool, setTool] = useState<Tool>('lists');
  return (
    <Card>
      <div role="group" aria-label="Tool" className="flex flex-wrap gap-1 mb-3">
        {TOOLS.map((t) => (
          <Button
            key={t.tool}
            type="button"
            variant={tool === t.tool ? 'primary' : 'secondary'}
            aria-pressed={tool === t.tool}
            className="px-3 py-1 text-sm"
            onClick={() => setTool(t.tool)}
          >
            {t.label}
          </Button>
        ))}
      </div>
      {tool === 'lists' && <ListsTool session={session} onSendToGraph={onSendToGraph} />}
      {tool === 'stats' && <StatsTool session={session} {...(onSendPlot ? { onSendPlot } : {})} />}
      {tool === 'matrices' && <MatrixTool session={session} />}
      {tool === 'solver' && <SolverTool session={session} />}
      {tool === 'calculus' && <CalculusTool session={session} />}
      {tool === 'ode' && <OdeTool session={session} {...(onSendOde ? { onSendOde } : {})} />}
      {tool === 'finance' && <FinanceTool session={session} />}
      {tool === 'numbers' && <NumbersTool session={session} />}
      {tool === 'units' && <UnitsTool session={session} {...(onInsert ? { onInsert } : {})} />}
    </Card>
  );
}

function Rows({ result, label }: { result: ToolResult<unknown> | null; label: string }) {
  if (!result) return null;
  if (!result.ok) {
    return (
      <p role="alert" className="mt-3 text-sm text-error">
        {result.error}
      </p>
    );
  }
  return (
    <dl aria-label={label} className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 font-mono text-sm">
      {result.rows.map((r, i) => (
        <div key={`${r.label}:${i}`} className="contents">
          <dt className="text-text-secondary">{r.label}</dt>
          <dd className="text-text-primary break-all tabular-nums select-all">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Field({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={`${labelClass} ${className}`}>
      {label}
      {children}
    </label>
  );
}

function TextField({
  label,
  value,
  onChange,
  placeholder,
  className,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  className?: string;
}) {
  return (
    <Field label={label} {...(className ? { className } : {})}>
      <input
        aria-label={label}
        className={fieldClass}
        value={value}
        autoComplete="off"
        spellCheck={false}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}

// --- Lists, statistics and regressions ---

function ListsTool({ session, onSendToGraph }: ToolsPanelProps) {
  const [xs, setXs] = useState('');
  const [ys, setYs] = useState('');
  const [kind, setKind] = useState<RegressionKind>('linear');
  const [result, setResult] = useState<ToolResult<FitData> | null>(null);

  const list = (label: string, value: string, set: (v: string) => void) => (
    <Field label={label}>
      <textarea
        aria-label={label}
        className={`${fieldClass} h-24 resize-y`}
        value={value}
        spellCheck={false}
        placeholder="1, 2, 3 or one per line"
        onChange={(e) => set(e.target.value)}
      />
    </Field>
  );

  return (
    <div>
      <div className="grid grid-cols-2 gap-2">
        {list('X list', xs, setXs)}
        {list('Y list', ys, setYs)}
      </div>
      <div className="flex flex-wrap items-end gap-2 mt-2">
        <Button
          type="button"
          variant="secondary"
          className="px-3 py-1 text-sm"
          onClick={() => setResult(runOneVar(xs, session))}
        >
          1-var stats
        </Button>
        <Button
          type="button"
          variant="secondary"
          className="px-3 py-1 text-sm"
          onClick={() => setResult(runTwoVar(xs, ys, session))}
        >
          2-var stats
        </Button>
        <Field label="Regression">
          <select
            aria-label="Regression"
            className={fieldClass}
            value={kind}
            onChange={(e) => setKind(e.target.value as RegressionKind)}
          >
            {REGRESSION_KINDS.map((k) => (
              <option key={k} value={k}>
                {k[0]!.toUpperCase() + k.slice(1)}: {REGRESSION_FORMS[k]}
              </option>
            ))}
          </select>
        </Field>
        <Button
          type="button"
          variant="secondary"
          className="px-3 py-1 text-sm"
          onClick={() => setResult(runRegression(kind, xs, ys, session))}
        >
          Fit
        </Button>
        {result?.ok && result.data && (
          <Button type="button" className="px-3 py-1 text-sm" onClick={() => onSendToGraph(result.data!)}>
            Send to graph
          </Button>
        )}
      </div>
      <Rows result={result} label="Statistics" />
    </div>
  );
}

// --- Stats: tests, intervals, ANOVA, describe, histogram, box plot (M-39, AC-197) ---

const STATS_GROUPS = ['Describe', 'Tests', 'Intervals', 'Plots'] as const;

function StatsTool({ session, onSendPlot }: { session: MathSession; onSendPlot?: (plot: GraphStatPlot) => void }) {
  const [id, setId] = useState<StatsToolId>('ttest');
  const [values, setValues] = useState<Record<string, string>>({});
  const [result, setResult] = useState<ToolResult<StatsData> | null>(null);
  const tool = STATS_TOOLS.find((t) => t.id === id)!;
  const value = (key: string, initial: string) => values[key] ?? initial;
  const set = (key: string) => (v: string) => setValues((old) => ({ ...old, [key]: v }));

  function run() {
    const typed: Record<string, string> = {};
    for (const f of tool.fields) typed[f.key] = value(f.key, f.initial);
    setResult(runStatsTool(id, typed, session));
  }

  const plot = result?.ok ? result.data?.plot : undefined;
  return (
    <div>
      <Field label="Statistic" className="max-w-xs">
        <select
          aria-label="Statistic"
          className={fieldClass}
          value={id}
          onChange={(e) => {
            setId(e.target.value as StatsToolId);
            setResult(null);
          }}
        >
          {STATS_GROUPS.map((g) => (
            <optgroup key={g} label={g}>
              {STATS_TOOLS.filter((t) => t.group === g).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </Field>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-2">
        {tool.fields.map((f) => {
          if (f.type === 'choice') {
            return (
              <Field key={f.key} label={f.label}>
                <select aria-label={f.label} className={fieldClass} value={value(f.key, f.initial)} onChange={(e) => set(f.key)(e.target.value)}>
                  {f.options!.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </Field>
            );
          }
          if (f.type === 'list' || f.type === 'rows') {
            return (
              <Field key={f.key} label={f.label} className="col-span-2">
                <textarea
                  aria-label={f.label}
                  className={`${fieldClass} h-20 resize-y`}
                  value={value(f.key, f.initial)}
                  spellCheck={false}
                  placeholder={f.type === 'rows' ? 'one list per line: 1, 2, 3' : '1, 2, 3 or one per line'}
                  onChange={(e) => set(f.key)(e.target.value)}
                />
              </Field>
            );
          }
          return <TextField key={f.key} label={f.label} value={value(f.key, f.initial)} onChange={set(f.key)} />;
        })}
      </div>
      <div className="flex flex-wrap gap-2 mt-2">
        <Button type="button" variant="secondary" className="px-3 py-1 text-sm" onClick={run}>
          {tool.group === 'Plots' ? 'Draw' : 'Run'}
        </Button>
        {plot && onSendPlot && (
          <Button type="button" className="px-3 py-1 text-sm" onClick={() => onSendPlot(plot)}>
            Send to graph
          </Button>
        )}
      </div>
      <Rows result={result} label="Stats result" />
    </div>
  );
}

// --- Matrices ---

type Cells = string[][];

function resize(cells: Cells, rows: number, cols: number): Cells {
  return Array.from({ length: rows }, (_, i) => Array.from({ length: cols }, (_, j) => cells[i]?.[j] ?? ''));
}

const SIZES = Array.from({ length: MATRIX_MAX }, (_, i) => i + 1);

function MatrixEditor({ name, cells, onChange }: { name: string; cells: Cells; onChange: (c: Cells) => void }) {
  const rows = cells.length;
  const cols = cells[0]?.length ?? 1;
  const sizeSelect = (label: string, value: number, set: (n: number) => void) => (
    <select
      aria-label={`${name} ${label}`}
      className={`${fieldClass} !w-auto`}
      value={value}
      onChange={(e) => set(Number(e.target.value))}
    >
      {SIZES.map((n) => (
        <option key={n} value={n}>
          {n}
        </option>
      ))}
    </select>
  );
  return (
    <fieldset className="min-w-0">
      <legend className="flex items-center gap-1 text-sm text-text-secondary mb-1">
        <span className="font-medium text-text-primary mr-1">{name}</span>
        {sizeSelect('rows', rows, (r) => onChange(resize(cells, r, cols)))}
        <span aria-hidden="true">×</span>
        {sizeSelect('columns', cols, (c) => onChange(resize(cells, rows, c)))}
      </legend>
      <div className="overflow-x-auto">
        <div
          className="grid gap-1"
          style={{
            gridTemplateColumns: `repeat(${cols}, minmax(3.5rem, 1fr))`,
          }}
        >
          {cells.map((row, i) =>
            row.map((v, j) => (
              <input
                key={`${i}-${j}`}
                aria-label={`${name} row ${i + 1} column ${j + 1}`}
                className={`${fieldClass} text-center`}
                value={v}
                placeholder="0"
                autoComplete="off"
                onChange={(e) =>
                  onChange(cells.map((r, a) => (a === i ? r.map((c, b) => (b === j ? e.target.value : c)) : r)))
                }
              />
            )),
          )}
        </div>
      </div>
    </fieldset>
  );
}

function MatrixTool({ session }: { session: MathSession }) {
  const [a, setA] = useState<Cells>(() => resize([], 2, 2));
  const [b, setB] = useState<Cells>(() => resize([], 2, 2));
  const [k, setK] = useState('2');
  const [result, setResult] = useState<ToolResult<unknown> | null>(null);
  const [last, setLast] = useState<MatrixOp | null>(null);

  function apply(op: MatrixOp) {
    setLast(op);
    setResult(runMatrixOp(op, a, b, k, session));
  }

  return (
    <div>
      <div className="grid gap-3 sm:grid-cols-2">
        <MatrixEditor name="A" cells={a} onChange={setA} />
        <MatrixEditor name="B" cells={b} onChange={setB} />
      </div>
      <p className="text-xs text-text-muted mt-1">
        For Solve Ax = b, b is the first column of B. Blank cells count as 0.
      </p>
      <div className="flex flex-wrap items-end gap-1 mt-2">
        {MATRIX_OPS.map((o) => (
          <Button
            key={o.op}
            type="button"
            variant={last === o.op ? 'primary' : 'secondary'}
            className="px-2 py-1 text-sm"
            onClick={() => apply(o.op)}
          >
            {o.label}
          </Button>
        ))}
        <TextField label="k" value={k} onChange={setK} className="w-20" />
      </div>
      <Rows result={result} label="Matrix result" />
    </div>
  );
}

// --- Solver ---

function SolverTool({ session }: { session: MathSession }) {
  const [expr, setExpr] = useState('');
  const [guess, setGuess] = useState('');
  const [lo, setLo] = useState('');
  const [hi, setHi] = useState('');
  const [coefs, setCoefs] = useState('');
  const [result, setResult] = useState<ToolResult<unknown> | null>(null);
  return (
    <div className="space-y-3">
      <form
        className="grid grid-cols-3 gap-2 items-end"
        onSubmit={(e) => {
          e.preventDefault();
          setResult(runSolve(expr, guess, lo, hi, session));
        }}
      >
        <TextField
          label="Equation in x"
          value={expr}
          onChange={setExpr}
          placeholder="x^3 - 2x = 1"
          className="col-span-3"
        />
        <TextField label="Guess" value={guess} onChange={setGuess} placeholder="0" />
        <TextField label="From (optional)" value={lo} onChange={setLo} />
        <TextField label="To (optional)" value={hi} onChange={setHi} />
        <Button type="submit" variant="secondary" className="col-span-3 py-1 text-sm">
          Solve
        </Button>
      </form>
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setResult(runPolyRoots(coefs, session));
        }}
      >
        <TextField
          label="Polynomial coefficients, highest power first (up to degree 6)"
          value={coefs}
          onChange={setCoefs}
          placeholder="1, 0, -2, 1"
          className="flex-1"
        />
        <Button type="submit" variant="secondary" className="py-1 text-sm">
          Roots
        </Button>
      </form>
      <Rows result={result} label="Solutions" />
    </div>
  );
}

// --- Calculus ---

const CALCULUS: {
  op: CalculusOp;
  label: string;
  variable: string;
  a: string;
  b?: string;
}[] = [
  { op: 'derivative', label: 'Derivative f′(x)', variable: 'x', a: 'At x' },
  {
    op: 'integral',
    label: 'Integral ∫ f dx',
    variable: 'x',
    a: 'From',
    b: 'To',
  },
  { op: 'sum', label: 'Sum Σ', variable: 'k', a: 'k from', b: 'to' },
  { op: 'product', label: 'Product Π', variable: 'k', a: 'k from', b: 'to' },
];

function CalculusTool({ session }: { session: MathSession }) {
  const [op, setOp] = useState<CalculusOp>('derivative');
  const [expr, setExpr] = useState('');
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const [result, setResult] = useState<ToolResult<unknown> | null>(null);
  const spec = CALCULUS.find((c) => c.op === op)!;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setResult(runCalculus(op, expr, a, b, session));
      }}
    >
      <div className="grid grid-cols-3 gap-2 items-end">
        <Field label="Tool" className="col-span-3">
          <select
            aria-label="Calculus tool"
            className={fieldClass}
            value={op}
            onChange={(e) => {
              setOp(e.target.value as CalculusOp);
              setResult(null);
            }}
          >
            {CALCULUS.map((c) => (
              <option key={c.op} value={c.op}>
                {c.label}
              </option>
            ))}
          </select>
        </Field>
        <TextField
          label={`Expression in ${spec.variable}`}
          value={expr}
          onChange={setExpr}
          placeholder={spec.variable === 'k' ? '1/k^2' : 'sin(x)^2'}
          className="col-span-3"
        />
        <TextField label={spec.a} value={a} onChange={setA} />
        {spec.b && <TextField label={spec.b} value={b} onChange={setB} />}
        <Button type="submit" variant="secondary" className="py-1 text-sm">
          Calculate
        </Button>
      </div>
      <Rows result={result} label="Calculus result" />
    </form>
  );
}

// --- Differential equations (M-41, AC-239) ---

function OdeTool({ session, onSendOde }: { session: MathSession; onSendOde?: (ode: OdeData) => void }) {
  const [f, setF] = useState('');
  const [x0, setX0] = useState('0');
  const [y0, setY0] = useState('1');
  const [x1, setX1] = useState('1');
  const [steps, setSteps] = useState('10');
  const [result, setResult] = useState<ToolResult<OdeData> | null>(null);
  const data = result?.ok ? result.data : undefined;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setResult(runOde(f, x0, y0, x1, steps, session));
      }}
    >
      <div className="grid grid-cols-4 gap-2 items-end">
        <TextField label="y′ = f(x, y)" value={f} onChange={setF} placeholder="x - y" className="col-span-4" />
        <TextField label="x0" value={x0} onChange={setX0} />
        <TextField label="y0 = y(x0)" value={y0} onChange={setY0} />
        <TextField label="to x1" value={x1} onChange={setX1} />
        <TextField label="Steps" value={steps} onChange={setSteps} />
      </div>
      <div className="flex gap-2 mt-2">
        <Button type="submit" variant="secondary" className="px-3 py-1 text-sm">
          Solve
        </Button>
        {data && onSendOde && (
          <Button type="button" className="px-3 py-1 text-sm" onClick={() => onSendOde(data)}>
            Send to graph
          </Button>
        )}
      </div>
      <Rows result={result} label="ODE table" />
    </form>
  );
}

// --- Finance (M-43, AC-251) ---

type FinanceMode = 'tvm' | 'cash' | 'amort';

const FINANCE_MODES: { mode: FinanceMode; label: string }[] = [
  { mode: 'tvm', label: 'TVM' },
  { mode: 'cash', label: 'Cash flows' },
  { mode: 'amort', label: 'Amortization' },
];

function FinanceTool({ session }: { session: MathSession }) {
  const [mode, setMode] = useState<FinanceMode>('tvm');
  const [tvm, setTvm] = useState<Record<TvmField, string>>({ n: '', i: '', pv: '', pmt: '', fv: '0' });
  const [py, setPy] = useState('12');
  const [cy, setCy] = useState('');
  const [begin, setBegin] = useState(false);
  const [rate, setRate] = useState('');
  const [cf0, setCf0] = useState('');
  const [flows, setFlows] = useState('');
  const [from, setFrom] = useState('1');
  const [to, setTo] = useState('12');
  const [result, setResult] = useState<ToolResult<unknown> | null>(null);
  const [amort, setAmort] = useState<AmortData | null>(null);
  const common = (
    <>
      <TextField label="P/Y" value={py} onChange={setPy} placeholder="1" />
      <TextField label="C/Y" value={cy} onChange={setCy} placeholder="= P/Y" />
      <label className={`${labelClass} flex items-center gap-2 self-end pb-1`}>
        <input type="checkbox" checked={begin} onChange={(e) => setBegin(e.target.checked)} />
        Payments at the beginning
      </label>
    </>
  );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setAmort(null);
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
          if (r.ok && r.data) setAmort(r.data);
        }
      }}
    >
      <div role="group" aria-label="Finance tool" className="flex flex-wrap gap-1 mb-2">
        {FINANCE_MODES.map((m) => (
          <Button
            key={m.mode}
            type="button"
            variant={mode === m.mode ? 'primary' : 'ghost'}
            aria-pressed={mode === m.mode}
            className="px-2 py-1 text-xs"
            onClick={() => {
              setMode(m.mode);
              setResult(null);
              setAmort(null);
            }}
          >
            {m.label}
          </Button>
        ))}
      </div>
      {mode === 'tvm' && (
        <>
          <p className="text-xs text-text-muted mb-2">Leave one field blank to solve it. Money paid out is negative.</p>
          <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
            {TVM_FIELDS.map(({ field, label }) => (
              <TextField key={field} label={label} value={tvm[field]} onChange={(v) => setTvm((t) => ({ ...t, [field]: v }))} />
            ))}
          </div>
          <div className="grid grid-cols-3 gap-2 mt-2">{common}</div>
        </>
      )}
      {mode === 'cash' && (
        <div className="grid grid-cols-3 gap-2">
          <TextField label="Rate % per period" value={rate} onChange={setRate} placeholder="8" />
          <TextField label="CF0" value={cf0} onChange={setCf0} placeholder="-10000" />
          <TextField label="Later flows" value={flows} onChange={setFlows} placeholder="3000, 4200, 6800" className="col-span-3" />
        </div>
      )}
      {mode === 'amort' && (
        <>
          <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
            <TextField label="I%" value={tvm.i} onChange={(v) => setTvm((t) => ({ ...t, i: v }))} />
            <TextField label="PV" value={tvm.pv} onChange={(v) => setTvm((t) => ({ ...t, pv: v }))} />
            <TextField label="PMT" value={tvm.pmt} onChange={(v) => setTvm((t) => ({ ...t, pmt: v }))} />
            <TextField label="From payment" value={from} onChange={setFrom} />
            <TextField label="To payment" value={to} onChange={setTo} />
          </div>
          <div className="grid grid-cols-3 gap-2 mt-2">{common}</div>
        </>
      )}
      <Button type="submit" variant="secondary" className="mt-2 px-3 py-1 text-sm">
        {mode === 'tvm' ? 'Solve' : mode === 'cash' ? 'NPV and IRR' : 'Table'}
      </Button>
      <Rows result={result} label="Finance result" />
      {amort && (
        <div className="mt-3 max-h-80 overflow-auto">
          <table aria-label="Amortization table" className="w-full font-mono text-xs tabular-nums">
            <thead className="text-text-secondary">
              <tr>
                <th className="text-left font-normal">#</th>
                <th className="text-right font-normal">Interest</th>
                <th className="text-right font-normal">Principal</th>
                <th className="text-right font-normal">Balance</th>
              </tr>
            </thead>
            <tbody className="text-text-primary">
              {amort.rows.map((r) => (
                <tr key={r.k}>
                  <td>{r.k}</td>
                  <td className="text-right">{formatReal(r.interest, 8)}</td>
                  <td className="text-right">{formatReal(r.principal, 8)}</td>
                  <td className="text-right">{formatReal(r.balance, 8)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </form>
  );
}

// --- Number tools ---

function NumbersTool({ session }: { session: MathSession }) {
  const [text, setText] = useState('');
  const [result, setResult] = useState<ToolResult<unknown> | null>(null);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setResult(runNumberFacts(text, session));
      }}
    >
      <div className="flex items-end gap-2">
        <TextField
          label="Number or expression"
          value={text}
          onChange={setText}
          placeholder="0.75, 360 or 0xFF"
          className="flex-1"
        />
        <Button type="submit" variant="secondary" className="py-1 text-sm">
          Convert
        </Button>
      </div>
      <p className="text-xs text-text-muted mt-1">
        Shows the fraction, bases 2, 8 and 16, and prime factors. gcd, lcm, mod, nCr, nPr and rand are on the More keys.
      </p>
      <Rows result={result} label="Number facts" />
    </form>
  );
}

// --- Units (M-38, AC-190) ---

const UNIT_CATEGORIES = Object.keys(units.UNIT_PICKER);

function UnitsTool({ session, onInsert }: { session: MathSession; onInsert?: (text: string) => void }) {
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
  const line = result?.ok ? result.data?.line : undefined;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        setResult(runUnitConvert(value, from, to, session));
      }}
    >
      <div role="group" aria-label="Unit category" className="flex flex-wrap gap-1 mb-2">
        {UNIT_CATEGORIES.map((c) => (
          <Button
            key={c}
            type="button"
            variant={c === category ? 'primary' : 'secondary'}
            aria-pressed={c === category}
            className="px-2 py-0.5 text-xs"
            onClick={() => pick(c)}
          >
            {c}
          </Button>
        ))}
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] gap-2 items-end">
        <TextField label="Value" value={value} onChange={setValue} placeholder="60" />
        <UnitSelect label="From" value={from} options={choices} onChange={setFrom} />
        <UnitSelect label="To" value={to} options={choices} onChange={setTo} />
        <Button type="submit" variant="secondary" className="py-1 text-sm">
          Convert
        </Button>
      </div>
      <p className="text-xs text-text-muted mt-1">
        Units also work on the line itself: 60 mph to km/h, 3 ft + 2 in, 5 kg * _g. Constants start with _ (_c, _h, _G).
      </p>
      <Rows result={result} label="Unit conversion" />
      {line && onInsert && (
        <Button type="button" variant="secondary" className="mt-2 py-1 text-sm" onClick={() => onInsert(line)}>
          Put in the line
        </Button>
      )}
    </form>
  );
}

function UnitSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly string[];
  onChange: (v: string) => void;
}) {
  return (
    <Field label={label}>
      <select aria-label={label} className={fieldClass} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    </Field>
  );
}
