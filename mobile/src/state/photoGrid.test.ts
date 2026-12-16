import { describe, expect, it } from 'vitest';
import { chunkRows } from './photoGrid.ts';

describe('chunkRows', () => {
  it('splits an exact multiple into equal rows', () => {
    expect(chunkRows([1, 2, 3, 4, 5, 6], 3)).toEqual([
      [1, 2, 3],
      [4, 5, 6],
    ]);
  });

  it('puts the remainder in a shorter final row', () => {
    const rows = chunkRows([1, 2, 3, 4, 5], 3);
    expect(rows).toEqual([
      [1, 2, 3],
      [4, 5],
    ]);
    expect(rows[1]).toHaveLength(2);
  });

  it('returns no rows for an empty list', () => {
    expect(chunkRows([], 3)).toEqual([]);
  });

  it('splits into single-item rows when perRow is 1', () => {
    expect(chunkRows([1, 2, 3], 1)).toEqual([[1], [2], [3]]);
  });

  it('returns a single row containing all items when perRow < 1', () => {
    expect(chunkRows([1, 2, 3], 0)).toEqual([[1, 2, 3]]);
  });
});
