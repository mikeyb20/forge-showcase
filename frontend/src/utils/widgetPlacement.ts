export const GRID_COLS = 4;

interface PlacedItem {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Skyline best-fit: the lowest, leftmost position where a `w`-wide item fits.
 *  Items fill in reading order and columns stay height-balanced, instead of
 *  every new widget stacking into a single column at x=0. */
export function findBestPosition(
  items: PlacedItem[],
  w: number,
  cols = GRID_COLS,
): { x: number; y: number } {
  const width = Math.min(Math.max(w, 1), cols);
  const colHeights = new Array<number>(cols).fill(0);
  for (const item of items) {
    // A just-added item can carry y=Infinity until the grid normalizes it.
    if (!Number.isFinite(item.y)) continue;
    const end = Math.min(item.x + item.w, cols);
    for (let c = Math.max(item.x, 0); c < end; c++) {
      colHeights[c] = Math.max(colHeights[c], item.y + item.h);
    }
  }
  let bestX = 0;
  let bestY = Infinity;
  for (let x = 0; x + width <= cols; x++) {
    const y = Math.max(...colHeights.slice(x, x + width));
    if (y < bestY) {
      bestY = y;
      bestX = x;
    }
  }
  return { x: bestX, y: bestY };
}
