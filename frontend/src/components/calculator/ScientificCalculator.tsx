import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  CALC_STORAGE_KEY,
  SCIENTIFIC_KEYS,
  SCIENTIFIC_KEYS_MORE,
  clearScientificHistory,
  clearScientificMemory,
  insertAtCursor,
  parseScientific,
  runScientificLine,
  scientificVariables,
  serializeScientific,
  setScientificAngle,
  setScientificComplex,
  setScientificExact,
  type AngleMode,
  type ComplexForm,
  type FitData,
  type OdeData,
  type GraphStatPlot,
  type ScientificState,
} from '@forge/sdk';
import { Card } from '../ui/Card.tsx';
import { Button } from '../ui/Button.tsx';
import { ToolsPanel } from './ToolsPanel.tsx';

const ANGLES: { angle: AngleMode; label: string }[] = [
  { angle: 'deg', label: 'DEG' },
  { angle: 'rad', label: 'RAD' },
];

type NumberMode = 'real' | ComplexForm;

const NUMBER_MODES: { mode: NumberMode; label: string; title: string }[] = [
  { mode: 'real', label: 'Real', title: 'Real numbers: sqrt(-1) is an error' },
  { mode: 'rect', label: 'a+bi', title: 'Complex answers as a + bi' },
  { mode: 'polar', label: 'r∠θ', title: 'Complex answers in polar form' },
];

/** Operator keys on the key pages: tonal in light themes (fix list 69); the rest stay neutral. */
const OPERATOR_KEYS = new Set(['x²', 'xʸ', 'x!', '(', ')', ',', '=', '%', '∠', '°']);

function numberMode(s: ScientificState): NumberMode {
  return s.session.complex ? (s.session.complexForm ?? 'rect') : 'real';
}

function loadState(): ScientificState {
  try {
    return parseScientific(localStorage.getItem(CALC_STORAGE_KEY));
  } catch {
    return parseScientific(null);
  }
}

/**
 * Scientific mode (F-22): a typed input line on Forge's math engine, function keys, DEG/RAD,
 * variables, and a history that can be re-used and edited and survives a reload (AC-90).
 * All behaviour lives in @forge/sdk (math/history.ts); this only renders it (AC-92).
 */
export function ScientificCalculator({
  onSendToGraph,
  onSendPlot,
  onSendOde,
}: { onSendToGraph?: (fit: FitData) => void; onSendPlot?: (plot: GraphStatPlot) => void; onSendOde?: (ode: OdeData) => void } = {}) {
  const [state, setState] = useState<ScientificState>(loadState);
  const [keyPage, setKeyPage] = useState<'main' | 'more'>('main');
  const [input, setInput] = useState('');
  // Position in the history while stepping with the arrow keys; null = typing a new line.
  const [recall, setRecall] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const pendingCursor = useRef<number | null>(null);
  const logEnd = useRef<HTMLLIElement>(null);

  useEffect(() => {
    try {
      localStorage.setItem(CALC_STORAGE_KEY, serializeScientific(state));
    } catch {
      // Storage full or blocked: the calculator still works for this visit.
    }
  }, [state]);

  useEffect(() => {
    logEnd.current?.scrollIntoView?.({ block: 'nearest' });
  }, [state.history.length]);

  // Put the cursor where an insert left it, once the new text is in the box.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (el && pendingCursor.current !== null) {
      el.focus();
      el.setSelectionRange(pendingCursor.current, pendingCursor.current);
      pendingCursor.current = null;
    }
  }, [input]);

  function insert(text: string) {
    const el = inputRef.current;
    const start = el?.selectionStart ?? input.length;
    const end = el?.selectionEnd ?? input.length;
    const r = insertAtCursor(input, start, end, text);
    pendingCursor.current = r.cursor;
    setInput(r.text);
    setRecall(null);
  }

  function edit(text: string) {
    pendingCursor.current = text.length;
    setInput(text);
    setRecall(null);
  }

  function submit() {
    if (input.trim() === '') return;
    setState((s) => runScientificLine(s, input));
    setInput('');
    setRecall(null);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    const h = state.history;
    if (h.length === 0 || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    let next: number | null;
    if (e.key === 'ArrowUp') next = recall === null ? h.length - 1 : Math.max(0, recall - 1);
    else next = recall === null || recall >= h.length - 1 ? null : recall + 1;
    setRecall(next);
    const text = next === null ? '' : h[next]!.input;
    pendingCursor.current = text.length;
    setInput(text);
  }

  const variables = scientificVariables(state.session);

  const toggle = (on: boolean) => (on ? 'tonal' : 'secondary');

  // Fix list 69 (C1): on wide screens the history and memory sit in a panel on the right and the
  // entry line, keys and modes on the left, so the page uses its width. Narrower, the wrappers are
  // `contents` and `order` stacks them as before: history, entry + keys, modes, memory.
  return (
    <div className="space-y-4">
      <div className="grid gap-4 items-start lg:grid-cols-[minmax(0,1fr)_20rem] xl:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="contents lg:flex lg:flex-col lg:gap-4 lg:min-w-0">
          <Card className="order-2 min-w-0">
            <form
              className="flex gap-2"
              onSubmit={(ev) => {
                ev.preventDefault();
                submit();
              }}
            >
              <input
                ref={inputRef}
                aria-label="Expression"
                value={input}
                autoComplete="off"
                spellCheck={false}
                onChange={(ev) => {
                  setInput(ev.target.value);
                  setRecall(null);
                }}
                onKeyDown={onKeyDown}
                className="flex-1 min-w-0 bg-surface-tertiary border border-border-default rounded-md px-3 py-2 font-mono text-text-primary placeholder:text-text-muted focus:outline-none focus:border-border-focus focus:ring-1 focus:ring-accent/50"
                placeholder="Expression"
              />
              <Button type="submit" aria-label="Calculate">
                =
              </Button>
            </form>

            <div role="group" aria-label="Key page" className="flex gap-1 mt-3">
              {(['main', 'more'] as const).map((p) => (
                <Button
                  key={p}
                  type="button"
                  variant={keyPage === p ? 'tonal' : 'ghost'}
                  aria-pressed={keyPage === p}
                  className="px-3 py-1 text-xs"
                  onClick={() => setKeyPage(p)}
                >
                  {p === 'main' ? 'Functions' : 'More'}
                </Button>
              ))}
            </div>
            <div className="grid grid-cols-5 sm:grid-cols-6 gap-1 mt-1">
              {(keyPage === 'main' ? SCIENTIFIC_KEYS : SCIENTIFIC_KEYS_MORE).map((k) => (
                <Button
                  key={k.label}
                  type="button"
                  variant={OPERATOR_KEYS.has(k.label) ? 'tonal' : 'secondary'}
                  className="px-1 py-1.5 text-sm"
                  title={k.title}
                  aria-label={k.title}
                  onClick={() => insert(k.insert)}
                >
                  {k.label}
                </Button>
              ))}
            </div>
          </Card>

          <Card className="order-3 min-w-0">
            <div className="grid gap-2 xl:grid-cols-[2fr_3fr_2fr]">
              <div role="group" aria-label="Angle mode" className="flex gap-1">
                {ANGLES.map((a) => (
                  <Button
                    key={a.angle}
                    type="button"
                    fullWidth
                    variant={toggle(state.session.angle === a.angle)}
                    aria-pressed={state.session.angle === a.angle}
                    className="px-1 text-sm"
                    onClick={() => setState((s) => setScientificAngle(s, a.angle))}
                  >
                    {a.label}
                  </Button>
                ))}
              </div>
              <div role="group" aria-label="Number mode" className="flex gap-1">
                {NUMBER_MODES.map((m) => (
                  <Button
                    key={m.mode}
                    type="button"
                    fullWidth
                    variant={toggle(numberMode(state) === m.mode)}
                    aria-pressed={numberMode(state) === m.mode}
                    title={m.title}
                    className="px-1 text-sm"
                    onClick={() => setState((s) => setScientificComplex(s, m.mode !== 'real', m.mode === 'polar' ? 'polar' : 'rect'))}
                  >
                    {m.label}
                  </Button>
                ))}
              </div>
              <div role="group" aria-label="Answer form" className="flex gap-1">
                {([true, false] as const).map((ex) => (
                  <Button
                    key={String(ex)}
                    type="button"
                    fullWidth
                    variant={toggle((state.session.exact === true) === ex)}
                    aria-pressed={(state.session.exact === true) === ex}
                    title={ex ? 'Exact answers: 1/3, 2√2, 3π/4' : 'Decimal answers'}
                    className="px-1 text-sm"
                    onClick={() => setState((s) => setScientificExact(s, ex))}
                  >
                    {ex ? 'Exact' : 'Decimal'}
                  </Button>
                ))}
              </div>
            </div>
          </Card>
        </div>

        <div data-testid="calculator-side-panel" className="contents lg:flex lg:flex-col lg:gap-4 lg:min-w-0">
          <Card className="order-1 min-w-0">
            <div className="flex items-center gap-2 mb-2">
              <h2 className="flex-1 text-sm font-medium text-text-secondary">History</h2>
              {state.history.length > 0 && (
                <Button type="button" variant="ghost" className="!px-2 !py-1 text-xs whitespace-nowrap" onClick={() => setState(clearScientificHistory)}>
                  Clear history
                </Button>
              )}
            </div>
            <ol
              aria-label="History"
              className="max-h-80 lg:max-h-[50vh] min-h-24 overflow-y-auto space-y-2 font-mono text-sm"
            >
              {state.history.length === 0 && (
                <li className="text-text-muted font-sans">
                  Type a line such as 2sin(30), a = 5 or f(x) = x^2 + 1, then press Enter.
                </li>
              )}
              {state.history.map((e) => (
                <li key={e.id} className="border-b border-border-default pb-2">
                  <button
                    type="button"
                    className="block w-full text-left text-text-secondary hover:text-text-primary truncate"
                    title="Edit this line"
                    aria-label={`Edit ${e.input}`}
                    onClick={() => edit(e.input)}
                  >
                    {e.input}
                  </button>
                  {e.value !== undefined ? (
                    <button
                      type="button"
                      className="block w-full text-right text-lg text-text-primary tabular-nums hover:text-accent truncate"
                      title="Insert this result"
                      aria-label={`Insert ${e.value}`}
                      onClick={() => insert(e.value!)}
                    >
                      {e.output}
                    </button>
                  ) : (
                    <p className={`text-right ${e.ok ? 'text-text-primary' : 'text-error'}`}>{e.output}</p>
                  )}
                </li>
              ))}
              <li ref={logEnd} aria-hidden="true" />
            </ol>
          </Card>
          <Card className="order-4 min-w-0">
            <div className="flex items-center gap-2 mb-2">
              <h2 className="flex-1 text-sm font-medium text-text-secondary">Memory</h2>
              {variables.length > 0 && (
                <Button type="button" variant="ghost" className="!px-2 !py-1 text-xs whitespace-nowrap" onClick={() => setState(clearScientificMemory)}>
                  Clear memory
                </Button>
              )}
            </div>
            {variables.length === 0 ? (
              <p className="text-sm text-text-muted">No variables yet. Type a = 5 or f(x) = x^2 to keep one.</p>
            ) : (
              <ul aria-label="Variables" className="space-y-1 font-mono text-sm">
                {variables.map((v) => (
                  <li key={`${v.name}:${v.insert}`}>
                    <button
                      type="button"
                      className="w-full text-left text-text-primary hover:text-accent truncate"
                      title={`Insert ${v.insert}`}
                      onClick={() => insert(v.insert)}
                    >
                      {v.text}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
      <ToolsPanel
        session={state.session}
        onSendToGraph={(fit) => onSendToGraph?.(fit)}
        onSendPlot={(plot) => onSendPlot?.(plot)}
        onSendOde={(ode) => onSendOde?.(ode)}
        onInsert={insert}
      />
    </div>
  );
}
