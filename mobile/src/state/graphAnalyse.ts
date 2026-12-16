import {
  findExtrema,
  findIntersections,
  findZeros,
  formatReal,
  type CompiledCurve,
  type PlotWindow,
} from '@forge/sdk';

export type GraphTool = 'zero' | 'min' | 'max' | 'intersect';

export const GRAPH_TOOLS: { tool: GraphTool; label: string }[] = [
  { tool: 'zero', label: 'Zeros' },
  { tool: 'min', label: 'Min' },
  { tool: 'max', label: 'Max' },
  { tool: 'intersect', label: 'Intersect' },
];

export interface GraphMarkerPoint {
  x: number;
  y: number;
  /** Curve index, for its colour. */
  curve: number;
}

export interface GraphAnalysis {
  lines: string[];
  markers: GraphMarkerPoint[];
}

const fmt = (v: number) => formatReal(v, 8);

/**
 * Graph analysis on the phone (M-31: zeros, min, max, intersect) over the visible x range,
 * with the same SDK finders the web graph uses. `curve` and `other` are compiled function
 * curves; intersect needs two different ones.
 */
export function analyseGraph(
  tool: GraphTool,
  curve: CompiledCurve | undefined,
  other: CompiledCurve | undefined,
  win: PlotWindow,
): GraphAnalysis {
  if (!curve?.f) return { lines: ['Enter a function first'], markers: [] };
  const name = `y${curve.index + 1}`;
  const { xMin, xMax } = win;
  let points: { x: number; y: number }[];
  let what: string;
  if (tool === 'intersect') {
    if (!other?.f || other.index === curve.index) return { lines: ['Pick two different curves'], markers: [] };
    points = findIntersections(curve.f, other.f, xMin, xMax);
    what = `${name} meets y${other.index + 1}`;
  } else if (tool === 'zero') {
    points = findZeros(curve.f, xMin, xMax);
    what = `${name} zero`;
  } else {
    points = findExtrema(curve.f, xMin, xMax, tool);
    what = `${name} ${tool === 'min' ? 'minimum' : 'maximum'}`;
  }
  if (points.length === 0) return { lines: [`No ${what.replace(/^y\d+ /, '')} in view`], markers: [] };
  return {
    lines: points.map((p) => `${what}: x = ${fmt(p.x)}, y = ${fmt(p.y)}`),
    markers: points.map((p) => ({ x: p.x, y: p.y, curve: curve.index })),
  };
}
