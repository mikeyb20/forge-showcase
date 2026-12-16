import { describe, expect, it } from 'vitest';
import { findBestPosition, GRID_COLS } from './widgetPlacement.ts';

describe('findBestPosition', () => {
  it('test_findBestPosition_empty_grid', () => {
    expect(findBestPosition([], 2)).toEqual({ x: 0, y: 0 });
  });

  it('test_findBestPosition_fills_row_left_to_right', () => {
    const items = [{ x: 0, y: 0, w: 2, h: 2 }];
    expect(findBestPosition(items, 2)).toEqual({ x: 2, y: 0 });
  });

  it('test_findBestPosition_wraps_to_next_row_under_shorter_column', () => {
    const items = [
      { x: 0, y: 0, w: 2, h: 3 },
      { x: 2, y: 0, w: 2, h: 2 },
    ];
    // Right column is shorter (h=2), so the next widget goes under it.
    expect(findBestPosition(items, 2)).toEqual({ x: 2, y: 2 });
  });

  it('test_findBestPosition_full_width_goes_below_everything', () => {
    const items = [
      { x: 0, y: 0, w: 2, h: 3 },
      { x: 2, y: 0, w: 2, h: 2 },
    ];
    expect(findBestPosition(items, GRID_COLS)).toEqual({ x: 0, y: 3 });
  });

  it('test_findBestPosition_clamps_width_to_cols', () => {
    expect(findBestPosition([], 9)).toEqual({ x: 0, y: 0 });
    expect(findBestPosition([{ x: 0, y: 0, w: 4, h: 1 }], 9)).toEqual({ x: 0, y: 1 });
  });

  it('test_findBestPosition_ignores_unnormalized_infinity_y', () => {
    const items = [
      { x: 0, y: 0, w: 2, h: 2 },
      { x: 0, y: Infinity, w: 2, h: 2 },
    ];
    expect(findBestPosition(items, 2)).toEqual({ x: 2, y: 0 });
  });
});
