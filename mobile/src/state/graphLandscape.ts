// Calculator graph in landscape (E15, D-132). The app stays portrait; only Calculator → Graph
// may turn, and then the graph takes the left of the screen at full height with the formulas
// listed on the right. Pure, so it is tested in node.
import { graphEntryLabel, type GraphState } from '@forge/sdk';

/** What the screen asks of the phone: held upright, or free to turn. */
export type OrientationWish = 'portrait' | 'free';

/** Only the Graph tab of a focused Calculator may turn; everything else stays upright. */
export function orientationFor(mode: 'basic' | 'scientific' | 'graph', focused: boolean): OrientationWish {
  return focused && mode === 'graph' ? 'free' : 'portrait';
}

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface LandscapeLayout {
  /** The graph, left, from the top edge to the bottom edge. */
  graph: { width: number; height: number };
  /** The formula list, right of the graph. */
  list: { width: number };
  /** Gap between them and round the edges. */
  pad: number;
}

/** Side list width: about a third of the screen, never too narrow to read nor wider than 320. */
const LIST_SHARE = 0.32;
const LIST_MIN = 180;
const LIST_MAX = 320;
const PAD = 8;

/** Landscape when the window is wider than tall. */
export function isLandscape(width: number, height: number): boolean {
  return width > height;
}

/**
 * The landscape split: graph on the left at the full height inside the safe area, formula list
 * on the right. Insets matter here: the 3-button bar and the camera cut-out move to the sides.
 */
export function landscapeLayout(width: number, height: number, insets: Insets): LandscapeLayout {
  const innerW = Math.max(0, width - insets.left - insets.right - 3 * PAD);
  const innerH = Math.max(0, height - insets.top - insets.bottom - 2 * PAD);
  const list = Math.round(Math.min(LIST_MAX, Math.max(LIST_MIN, innerW * LIST_SHARE)));
  const listW = Math.min(list, Math.round(innerW / 2));
  return { graph: { width: innerW - listW, height: innerH }, list: { width: listW }, pad: PAD };
}

export interface FormulaRow {
  /** The entry's place, which picks its colour. */
  index: number;
  label: string;
  text: string;
  visible: boolean;
}

/** The formulas to list beside the graph: every entry with text, in order, with its label. */
export function landscapeFormulas(graph: GraphState): FormulaRow[] {
  const rows: FormulaRow[] = [];
  if (graph.kind === '4d') return rows; // the phone doesn't draw 4D (web only)
  if (graph.kind === '3d') {
    (graph.space?.entries ?? []).forEach((e, index) => {
      if (e.text.trim() !== '') rows.push({ index, label: graphEntryLabel('3d', index), text: e.text, visible: e.visible });
    });
    return rows;
  }
  graph.entries.forEach((e, index) => {
    if (e.text.trim() === '' && (graph.kind !== 'parametric' || e.textY.trim() === '')) return;
    const param = graph.kind === 'parametric';
    const label = param ? `x${index + 1}, y${index + 1} =` : graphEntryLabel(graph.kind, index, 'x');
    rows.push({ index, label, text: param ? `${e.text}, ${e.textY}` : e.text, visible: e.visible });
  });
  return rows;
}
