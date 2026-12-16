// 3D surfaces on the phone calculator (E16, D-133): surfaces z = f(x, y) only. The SDK does the
// maths (graph3d.ts: meshOf, frame3D, rotateView, zoomView, the same code the web canvas uses);
// this file holds the phone's choices: which entries it draws, how fine the mesh is, the drag and
// pinch arithmetic and each cell's fill. Pure, so it is tested in node.
import {
  compile3D,
  createGraph3D,
  darkenHex,
  graphSession,
  meshOf,
  mixHex,
  rotateView,
  zoomView,
  type GraphState,
  type Graph3DState,
  type MathSession,
  type Mesh3D,
  type Quad3D,
  type View3D,
} from '@forge/sdk';

/**
 * Mesh cells per side. SVG draws one path per cell, so the phone stays well under the web's 56:
 * 28 × 28 = 784 cells at rest, 14 × 14 = 196 while a finger is down so a drag keeps up.
 */
export const MESH_CELLS_REST = 28;
export const MESH_CELLS_MOVING = 14;

export const SURFACE_ONLY_NOTE = 'The phone draws surfaces z = f(x, y); this one is on the web';

export interface PhoneMeshes {
  /** One per entry place; null = blank, hidden, an error or not a surface. */
  meshes: (Mesh3D | null)[];
  /** One per entry place: why it isn't drawn, or null. */
  errors: (string | null)[];
}

/** The 3D graph's state, or a fresh one when the stored graph has none yet. */
export function spaceOf(graph: GraphState): Graph3DState {
  return graph.space ?? createGraph3D();
}

/**
 * Meshes for the entries the phone can draw. Curves, parametric and complex surfaces stay
 * in the stored graph untouched and get a note that they are on the web (D-133).
 */
export function phoneMeshes(graph: GraphState, session: MathSession, moving: boolean): PhoneMeshes {
  const space = spaceOf(graph);
  const live = graphSession(graph, session);
  const cells = moving ? MESH_CELLS_MOVING : MESH_CELLS_REST;
  const meshes: (Mesh3D | null)[] = [];
  const errors: (string | null)[] = [];
  for (const e of space.entries) {
    if (e.text.trim() === '') {
      meshes.push(null);
      errors.push(null);
      continue;
    }
    const c = compile3D(e.text, live);
    if (!c.ok) {
      meshes.push(null);
      errors.push(c.error.message);
      continue;
    }
    if (c.value.kind !== 'surface') {
      meshes.push(null);
      errors.push(SURFACE_ONLY_NOTE);
      continue;
    }
    meshes.push(e.visible ? meshOf(c.value, space.range, space.params, cells) : null);
    errors.push(null);
  }
  return { meshes, errors };
}

/** One drag or pinch on the 3D view: starts from the view under the fingers when it began. */
export interface TurnGesture {
  start: View3D;
}

export function startTurn(view: View3D): TurnGesture {
  return { start: view };
}

/** One finger: turn by how far it has moved since the start (0.5° per dp, the web's rate). */
export function dragTurn(g: TurnGesture, translationX: number, translationY: number): View3D {
  return rotateView(g.start, translationX, translationY);
}

/** Two fingers: zoom by the pinch scale since the start, within the SDK's 0.2 to 8. */
export function pinchZoom(g: TurnGesture, scale: number): View3D {
  return zoomView(g.start, Number.isFinite(scale) && scale > 0 ? scale : 1);
}

/** A cell's SVG path from its four projected corners. */
export function quadPath(q: Quad3D): string {
  const p = q.pts;
  return `M${p[0].toFixed(1)} ${p[1].toFixed(1)}L${p[2].toFixed(1)} ${p[3].toFixed(1)}L${p[4].toFixed(1)} ${p[5].toFixed(1)}L${p[6].toFixed(1)} ${p[7].toFixed(1)}Z`;
}

/** A cell's fill: low → high between two theme colours by height, darkened by the light (as on the web). */
export function quadFill(q: Quad3D, low: string, high: string): string {
  const along = q.map === 'ramp' && q.tone !== undefined && Number.isFinite(q.tone) ? q.tone : q.height;
  return darkenHex(mixHex(low, high, along), 1 - q.shade);
}
