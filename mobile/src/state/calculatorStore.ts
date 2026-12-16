import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  CALC_MODE_KEY,
  CALC_STORAGE_KEY,
  GRAPH_STORAGE_KEY,
  parseCalculatorMode,
  parseGraph,
  parseScientific,
  serializeGraph,
  serializeScientific,
  sendFitToGraph,
  sendStatPlotToGraph,
  sendOdeToGraph,
  type CalculatorMode,
  type FitData,
  type OdeData,
  type GraphStatPlot,
  type GraphState,
  type ScientificState,
} from '@forge/sdk';

export interface CalculatorSnapshot {
  mode: CalculatorMode;
  scientific: ScientificState;
  /** Graph mode (M-31): same key and format as the web graph (forge_graph_v1). */
  graph: GraphState;
}

/**
 * AsyncStorage-backed calculator mode, scientific state (history, variables, angle) and graph so they
 * survive an app restart (AC-90). Same shape as DeckModeStore: a synchronous cache written
 * through asynchronously; `hydrate()` is lazy and memoised, and a write that lands while the
 * read is in flight wins over the stored value. Same keys and format as the web page.
 */
export class CalculatorStore {
  private cache: CalculatorSnapshot = { mode: 'basic', scientific: parseScientific(null), graph: parseGraph(null) };
  private hydration: Promise<CalculatorSnapshot> | null = null;
  private modeDirty = false;
  private stateDirty = false;
  private graphDirty = false;

  hydrate(): Promise<CalculatorSnapshot> {
    if (!this.hydration) {
      this.hydration = Promise.all([
        AsyncStorage.getItem(CALC_MODE_KEY),
        AsyncStorage.getItem(CALC_STORAGE_KEY),
        AsyncStorage.getItem(GRAPH_STORAGE_KEY),
      ])
        .then(([mode, raw, graph]) => {
          if (!this.graphDirty) this.cache = { ...this.cache, graph: parseGraph(graph) };
          if (!this.modeDirty) this.cache = { ...this.cache, mode: parseCalculatorMode(mode) };
          if (!this.stateDirty) this.cache = { ...this.cache, scientific: parseScientific(raw) };
          return this.cache;
        })
        .catch(() => this.cache);
    }
    return this.hydration;
  }

  get(): CalculatorSnapshot {
    return this.cache;
  }

  setMode(mode: CalculatorMode): void {
    this.cache = { ...this.cache, mode: parseCalculatorMode(mode) };
    this.modeDirty = true;
    AsyncStorage.setItem(CALC_MODE_KEY, this.cache.mode).catch(() => {});
  }

  setScientific(state: ScientificState): void {
    this.cache = { ...this.cache, scientific: state };
    this.stateDirty = true;
    AsyncStorage.setItem(CALC_STORAGE_KEY, serializeScientific(state)).catch(() => {});
  }

  setGraph(graph: GraphState): void {
    this.cache = { ...this.cache, graph };
    this.graphDirty = true;
    AsyncStorage.setItem(GRAPH_STORAGE_KEY, serializeGraph(graph)).catch(() => {});
  }

  /** Tools > Fit > Send to graph (AC-166): the fitted curve and its points, then graph mode. */
  sendFit(fit: FitData): void {
    this.setGraph(sendFitToGraph(this.cache.graph, fit.fit.expression, fit.xs, fit.ys));
    this.setMode('graph');
  }

  /** Tools > Stats > Send to graph (AC-198): a histogram or box plot, then graph mode. */
  sendPlot(plot: GraphStatPlot): void {
    this.setGraph(sendStatPlotToGraph(this.cache.graph, plot));
    this.setMode('graph');
  }

  /** Tools > ODE > Send to graph (AC-239): the slope field and solution, then graph mode. */
  sendOde(ode: OdeData): void {
    this.setGraph(sendOdeToGraph(this.cache.graph, ode.entry, ode.xs, ode.ys));
    this.setMode('graph');
  }
}

/** App-wide instance used by the Calculator screen. */
export const calculatorStore = new CalculatorStore();
