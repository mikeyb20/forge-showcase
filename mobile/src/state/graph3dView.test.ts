import { describe, expect, it } from 'vitest';
import { createGraph3D, createGraphState, createScientificState, frame3D, type GraphState } from '@forge/sdk';
import { MESH_CELLS_MOVING, MESH_CELLS_REST, SURFACE_ONLY_NOTE, dragTurn, phoneMeshes, pinchZoom, quadFill, quadPath, startTurn } from './graph3dView.ts';

const session = createScientificState().session;

function with3D(...texts: string[]): GraphState {
  const space = createGraph3D();
  texts.forEach((text, i) => (space.entries[i] = { text, visible: true }));
  return { ...createGraphState(), kind: '3d', space };
}

describe('phone 3D surfaces (E16)', () => {
  it('Calculator: drag turns the 3D view (E16)', () => {
    const g = with3D('z = sin(x)*cos(y)');
    const view = g.space!.view;
    const turn = startTurn(view);
    // A drag 40 dp right and 20 dp down: 20° round, 10° more tilt (the web's 0.5° per px).
    const turned = dragTurn(turn, 40, 20);
    expect(turned.yaw).toBeCloseTo(view.yaw + 20);
    expect(turned.pitch).toBeCloseTo(view.pitch + 10);
    // Moves are measured from the start, so a later move doesn't add up the earlier ones.
    expect(dragTurn(turn, 40, 20)).toEqual(turned);
    // And the drawing turns with it: the same surface projects to other screen points.
    const { meshes } = phoneMeshes(g, session, false);
    const size = { width: 360, height: 320 };
    const before = frame3D(meshes, g.space!.range, view, size);
    const after = frame3D(meshes, g.space!.range, turned, size);
    expect(before.quads.length).toBe(MESH_CELLS_REST * MESH_CELLS_REST);
    expect(after.quads.length).toBe(before.quads.length);
    expect(after.quads[0]!.pts).not.toEqual(before.quads[0]!.pts);
  });

  it('pinch zooms from the start view within the SDK limits', () => {
    const view = { yaw: 35, pitch: 25, zoom: 1 };
    expect(pinchZoom(startTurn(view), 2).zoom).toBe(2);
    expect(pinchZoom(startTurn(view), 100).zoom).toBe(8);
    expect(pinchZoom(startTurn(view), NaN).zoom).toBe(1);
  });

  it('draws a coarser mesh while a finger is down', () => {
    const { meshes } = phoneMeshes(with3D('x^2 - y^2'), session, true);
    expect(meshes[0]!.nu).toBe(MESH_CELLS_MOVING);
  });

  it('draws surfaces only: curves and parametric surfaces get a note and stay stored', () => {
    const g = with3D('z = x + y', '(cos(t), sin(t), t)', '(u, v, u*v)', 'z = (');
    const { meshes, errors } = phoneMeshes(g, session, false);
    expect(meshes[0]).not.toBeNull();
    expect(errors[0]).toBeNull();
    expect(meshes[1]).toBeNull();
    expect(errors[1]).toBe(SURFACE_ONLY_NOTE);
    expect(errors[2]).toBe(SURFACE_ONLY_NOTE);
    expect(errors[3]).toBeTruthy();
    expect(g.space!.entries[1]!.text).toBe('(cos(t), sin(t), t)');
  });

  it('uses the graph sliders and skips hidden entries', () => {
    const g = with3D('z = a*x');
    g.sliders = [{ name: 'a', value: 2, min: -5, max: 5, step: 0.1 }];
    const { meshes } = phoneMeshes(g, session, false);
    // x = xMin = -5 at the first node, so z = 2 * -5 = -10 is outside the box: a hole.
    expect(Number.isNaN(meshes[0]!.pts[2]!)).toBe(true);
    g.space!.entries[0] = { ...g.space!.entries[0]!, visible: false };
    expect(phoneMeshes(g, session, false).meshes[0]).toBeNull();
  });

  it('paints a cell as an SVG path, coloured by height and darkened by the light', () => {
    const q = { pts: [0, 0, 10, 0, 10, 10, 0, 10] as [number, number, number, number, number, number, number, number], near: 0, shade: 1, height: 1, entry: 0 };
    expect(quadPath(q)).toBe('M0.0 0.0L10.0 0.0L10.0 10.0L0.0 10.0Z');
    expect(quadFill(q, '#000000', '#ffffff')).toBe('#ffffff');
    expect(quadFill({ ...q, height: 0 }, '#000000', '#ffffff')).toBe('#000000');
    expect(quadFill({ ...q, shade: 0.5 }, '#000000', '#ffffff')).toBe('#808080');
  });
});
