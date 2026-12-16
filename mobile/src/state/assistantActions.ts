import {
  applyGraphHandoff,
  applyScientificHandoff,
  assistantAction,
  checkCalculatorHandoff,
  handoffLinesOk,
  nowPlayingLine,
  assistantCalculate,
  assistantCalculationLine,
  assistantCalculationError,
  calculatorStateWithExpression,
  libraryApi,
  librarySearchTarget,
  parseScientific,
  resolveArticleTarget,
  runAssistantPlayerAction,
  serializeScientific,
} from '@forge/sdk';
import type {
  AngleMode,
  AssistantAction,
  AssistantPlayer,
  AssistantReply,
  CalculatorHandoff,
  CalculatorMode,
  GraphState,
  LibraryLookup,
  ScientificState,
} from '@forge/sdk';

/** The answer line of a calculate reply, worked out on the phone (AC-215, AC-216). */
export type MobileCalculation = { ok: true; line: string } | { ok: false; line: string; kind: string };

/**
 * Work a calculate reply's expression out on the phone with the SDK's calculate() entry
 * point (complex mode on, the server's angle). "= 12" on success; "Divide by zero: …" with
 * the error kind on failure. Never throws.
 */
export function mobileCalculation(expression: string, angle: AngleMode): MobileCalculation {
  const r = assistantCalculate(expression, angle);
  return r.ok ? { ok: true, line: assistantCalculationLine(r) } : { ok: false, line: assistantCalculationError(r.error), kind: r.error.kind };
}

/** What the screen shows under a reply after its client action ran on the phone. */
export interface MobileReplyEffect {
  note?: string;
}

/**
 * Run an M-26 reply's client action on the phone (F-31): the reader opens, the phone's own
 * player plays, pauses or skips (AC-204, AC-206, AC-217). Returns what to show, if anything.
 */
export function runMobileAssistantAction(
  reply: AssistantReply | null,
  deps: {
    player: AssistantPlayer | null;
    open: (path: string) => boolean;
    /** The phone's Calculator store; the calculator action is skipped without one. */
    calculator?: CalculatorHandoffStore;
    /** The library to look books and titles up in (tests pass a fake). */
    library?: LibraryLookup;
    /** A note to show once a later step (a library lookup) has finished. */
    later?: (effect: MobileReplyEffect) => void;
  },
): MobileReplyEffect | null {
  const action = assistantAction(reply);
  if (!action) return null;
  switch (action.type) {
    case 'open':
      return deps.open(action.path) ? null : { note: 'Open it from Notes.' };
    case 'play':
    case 'player':
      if (!deps.player || !runAssistantPlayerAction(deps.player, action)) {
        return action.type === 'play' ? { note: 'The player is not ready.' } : { note: 'Nothing is playing.' };
      }
      return null;
    // Fix list 4/5 actions (the web runs them in AssistantReplyExtras).
    case 'calculator':
      if (!deps.calculator) return { note: 'Open the Calculator to see it.' };
      void applyCalculatorHandoff(deps.calculator, action, deps.open);
      return null;
    case 'library_search':
      // M-45: the in-app Library. A named book needs the catalogue first.
      if (!action.book) return deps.open(action.fallbackPath) ? null : { note: 'Open it from the Library.' };
      void openLibraryAction(action, deps);
      return null;
    case 'open_article':
      void openLibraryAction(action, deps);
      return null;
    case 'now_playing':
      return { note: nowPlayingLine(deps.player) };
    case 'appearance':
      return { note: 'Change the theme in Settings on the phone.' };
    default:
      return null;
  }
}

type LibraryAction = Extract<AssistantAction, { type: 'library_search' | 'open_article' }>;

/**
 * Where a library reply opens in the phone's Library (fix list 5, M-45), the same way as the
 * web: a named book's own search, or the article the title names (else that book's search
 * for it, with a note). Never throws.
 */
export async function libraryActionTarget(
  action: LibraryAction,
  lookup: LibraryLookup = libraryApi,
): Promise<{ path: string; note?: string }> {
  if (action.type === 'library_search') {
    try {
      return { path: librarySearchTarget(action, await lookup.books()) };
    } catch {
      return { path: action.fallbackPath };
    }
  }
  const { path, found } = await resolveArticleTarget(action, lookup);
  return found ? { path } : { path, note: `No article is titled "${action.title}"; showing the search.` };
}

async function openLibraryAction(
  action: LibraryAction,
  deps: { open: (path: string) => boolean; library?: LibraryLookup; later?: (effect: MobileReplyEffect) => void },
): Promise<void> {
  const { path, note } = await libraryActionTarget(action, deps.library);
  const opened = deps.open(path);
  const shown = opened ? note : 'Open it from the Library.';
  if (shown) deps.later?.({ note: shown });
}

/** The parts of the phone's CalculatorStore the assistant's calculator action uses. */
export interface CalculatorHandoffStore {
  hydrate(): Promise<{ scientific: ScientificState; graph: GraphState }>;
  setScientific(state: ScientificState): void;
  setGraph(graph: GraphState): void;
  setMode(mode: CalculatorMode): void;
}

/**
 * calculator_open on the phone: check the lines the same way as the web Calculator page,
 * put the good ones on the graph or in the scientific history, then open the Calculator.
 */
export async function applyCalculatorHandoff(
  store: CalculatorHandoffStore,
  h: CalculatorHandoff,
  open: (path: string) => boolean,
): Promise<void> {
  const snap = await store.hydrate();
  const ok = handoffLinesOk(checkCalculatorHandoff(h, snap.scientific.session));
  if (h.mode === 'graph') {
    store.setGraph(applyGraphHandoff(snap.graph, ok, snap.scientific.session));
  } else {
    store.setScientific(applyScientificHandoff(snap.scientific, ok));
  }
  store.setMode(h.mode);
  open('/calculator');
}

/** The parts of the phone's CalculatorStore "Open in Calculator" uses. */
export interface CalculatorStoreLike {
  hydrate(): Promise<{ scientific: ScientificState }>;
  setScientific(state: ScientificState): void;
  setMode(mode: CalculatorMode): void;
}

/**
 * "Open in Calculator" (AC-215): the expression goes into the scientific history (same key
 * and format as the web), the Calculator opens in scientific mode, ready to re-use or edit.
 */
export async function openCalculatorWith(
  store: CalculatorStoreLike,
  expression: string,
  angle: AngleMode,
  open: (path: string) => boolean,
): Promise<void> {
  const snap = await store.hydrate();
  store.setScientific(
    parseScientific(calculatorStateWithExpression(serializeScientific(snap.scientific), expression, angle)),
  );
  store.setMode('scientific');
  open('/calculator');
}
