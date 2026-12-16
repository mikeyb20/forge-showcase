import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  CALC_MODE_KEY,
  CALC_STORAGE_KEY,
  GRAPH_STORAGE_KEY,
  applyGraphHandoff,
  applyScientificHandoff,
  checkCalculatorHandoff,
  handoffLinesOk,
  parseCalculatorHandoff,
  parseScientific,
  serializeScientific,
  type CalculatorHandoffLine,
  type CalculatorHandoffMode,
  parseCalculatorMode,
  parseGraph,
  sendFitToGraph,
  sendOdeToGraph,
  sendStatPlotToGraph,
  serializeGraph,
  type CalculatorMode,
  type FitData,
  type OdeData,
  type GraphStatPlot,
} from '@forge/sdk';
import { AppShell } from '../components/layout/AppShell.tsx';
import { Card } from '../components/ui/Card.tsx';
import { Button } from '../components/ui/Button.tsx';
import { BasicKeypad } from '../components/calculator/BasicKeypad.tsx';
import { ScientificCalculator } from '../components/calculator/ScientificCalculator.tsx';
import { GraphPanel } from '../components/calculator/GraphPanel.tsx';

const MODES: { mode: CalculatorMode; label: string }[] = [
  { mode: 'basic', label: 'Basic' },
  { mode: 'scientific', label: 'Scientific' },
  { mode: 'graph', label: 'Graph' },
];

/** What the last Assistant handoff did, for the note above the calculator. */
interface HandoffNote {
  mode: CalculatorHandoffMode;
  lines: CalculatorHandoffLine[];
}

/**
 * The Assistant's handoff (calculator_open, fix list 6): `?mode=graph&expr=…` in the URL.
 * Each line is checked with the SDK parser; the ones that read go into the stored graph or
 * the scientific history, which the panel reads when it mounts. Returns what happened.
 */
function applyHandoff(search: string): HandoffNote | null {
  const h = parseCalculatorHandoff(search);
  if (!h) return null;
  let sci;
  try {
    sci = parseScientific(localStorage.getItem(CALC_STORAGE_KEY));
  } catch {
    sci = parseScientific(null);
  }
  const lines = checkCalculatorHandoff(h, sci.session);
  const ok = handoffLinesOk(lines);
  try {
    if (h.mode === 'graph') {
      const graph = applyGraphHandoff(parseGraph(localStorage.getItem(GRAPH_STORAGE_KEY)), ok, sci.session);
      localStorage.setItem(GRAPH_STORAGE_KEY, serializeGraph(graph));
    } else {
      localStorage.setItem(CALC_STORAGE_KEY, serializeScientific(applyScientificHandoff(sci, ok)));
    }
  } catch {
    // storage blocked: nothing to carry over
  }
  return { mode: h.mode, lines };
}

function HandoffBanner({ note, onClose }: { note: HandoffNote; onClose: () => void }) {
  const ok = note.lines.filter((l) => l.ok).length;
  const failed = note.lines.filter((l) => !l.ok);
  const where = note.mode === 'graph' ? 'the graph' : 'the history';
  return (
    <div
      role="status"
      data-testid="calculator-handoff"
      className="mb-4 rounded-lg border border-border-default bg-surface-secondary px-4 py-3 text-sm flex gap-3 items-start"
    >
      <div className="flex-1 space-y-1">
        <p className="text-text-primary">
          {ok > 0
            ? `From the Assistant: ${ok} ${ok === 1 ? 'line' : 'lines'} added to ${where}.`
            : 'From the Assistant: none of the lines could be read.'}
        </p>
        {failed.length > 0 && (
          <ul className="space-y-0.5" aria-label="Lines not added">
            {failed.map((l, i) => (
              <li key={i} className="text-error">
                Not added: <span className="font-mono">{l.expression}</span> ({l.error})
              </li>
            ))}
          </ul>
        )}
      </div>
      <Button variant="ghost" className="text-xs px-2 py-1" onClick={onClose}>
        Dismiss
      </Button>
    </div>
  );
}

export function CalculatorPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const [mode, setMode] = useState<CalculatorMode>(() =>
    parseCalculatorMode(localStorage.getItem(CALC_MODE_KEY)),
  );
  // Bumped after a handoff so the panel mounts again and reads the stored state.
  const [panelKey, setPanelKey] = useState(0);
  const [handoff, setHandoff] = useState<HandoffNote | null>(null);
  // A handoff URL is applied once (StrictMode runs effects twice), then dropped from the URL
  // so a reload or Back does not add the lines again.
  const applied = useRef<string | null>(null);
  useEffect(() => {
    if (!location.search || applied.current === location.key) return;
    const note = applyHandoff(location.search);
    if (!note) return;
    applied.current = location.key;
    /* eslint-disable react-hooks/set-state-in-effect -- the URL is an outside input, read once */
    setMode(note.mode);
    setPanelKey((k) => k + 1);
    setHandoff(note);
    /* eslint-enable react-hooks/set-state-in-effect */
    navigate('/calculator', { replace: true });
  }, [location.search, location.key, navigate]);

  useEffect(() => {
    localStorage.setItem(CALC_MODE_KEY, mode);
  }, [mode]);

  // A regression from the Tools panel: put the curve and points on the stored graph, then
  // switch to graph mode, which reads it on mount.
  function sendToGraph({ fit, xs, ys }: FitData) {
    try {
      const graph = parseGraph(localStorage.getItem(GRAPH_STORAGE_KEY));
      localStorage.setItem(GRAPH_STORAGE_KEY, serializeGraph(sendFitToGraph(graph, fit.expression, xs, ys)));
    } catch {
      // storage blocked: nothing to carry over
    }
    setMode('graph');
  }

  // A histogram or box plot from the Stats tool (AC-198), the same way.
  function sendPlotToGraph(plot: GraphStatPlot) {
    try {
      const graph = parseGraph(localStorage.getItem(GRAPH_STORAGE_KEY));
      localStorage.setItem(GRAPH_STORAGE_KEY, serializeGraph(sendStatPlotToGraph(graph, plot)));
    } catch {
      // storage blocked: nothing to carry over
    }
    setMode('graph');
  }

  // An ODE from the Tools panel (AC-239): its slope field and solution, the same way.
  function sendOdeGraph({ entry, xs, ys }: OdeData) {
    try {
      const graph = parseGraph(localStorage.getItem(GRAPH_STORAGE_KEY));
      localStorage.setItem(GRAPH_STORAGE_KEY, serializeGraph(sendOdeToGraph(graph, entry, xs, ys)));
    } catch {
      // storage blocked: nothing to carry over
    }
    setMode('graph');
  }

  // Fix list 69: scientific uses the page width too (history + memory panel on the right).
  const width = mode === 'basic' ? 'max-w-sm' : 'max-w-7xl';
  return (
    <AppShell>
      <div className={`p-6 mx-auto ${width}`}>
        <div role="group" aria-label="Calculator mode" className="flex gap-2 mb-4">
          {MODES.map((m) => (
            <Button
              key={m.mode}
              variant={mode === m.mode ? 'tonal' : 'secondary'}
              aria-pressed={mode === m.mode}
              onClick={() => setMode(m.mode)}
            >
              {m.label}
            </Button>
          ))}
        </div>
        {handoff && <HandoffBanner note={handoff} onClose={() => setHandoff(null)} />}
        {mode === 'graph' ? (
          <GraphPanel key={panelKey} />
        ) : mode === 'scientific' ? (
          <ScientificCalculator
            key={panelKey}
            onSendToGraph={sendToGraph}
            onSendPlot={sendPlotToGraph}
            onSendOde={sendOdeGraph}
          />
        ) : (
          <Card>
            <BasicKeypad />
          </Card>
        )}
      </div>
    </AppShell>
  );
}
