import { describe, expect, it } from 'vitest';
import { PAN_COMMIT_MS, panStep, startPan } from './graphPan.ts';

describe('graph drag (fix list 74)', () => {
  it('shifts the drawing under the finger between re-samples', () => {
    const tr = startPan(1000);
    expect(panStep(tr, 10, -4, 1016)).toEqual({ commit: false, shift: { x: 10, y: -4 } });
    expect(panStep(tr, 30, -8, 1050)).toEqual({ commit: false, shift: { x: 30, y: -8 } });
  });

  it('re-samples every PAN_COMMIT_MS, then shifts from there', () => {
    const tr = startPan(0);
    expect(panStep(tr, 50, 20, PAN_COMMIT_MS)).toEqual({ commit: true, shift: { x: 0, y: 0 } });
    expect(tr.committed).toEqual({ x: 50, y: 20 });
    expect(panStep(tr, 65, 18, PAN_COMMIT_MS + 16)).toEqual({ commit: false, shift: { x: 15, y: -2 } });
    expect(panStep(tr, 90, 10, 2 * PAN_COMMIT_MS + 1).commit).toBe(true);
  });
});
