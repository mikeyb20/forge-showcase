import type { ImageListItem } from '@forge/sdk';

export const GAP = 4;

/** Width / height as shown. EXIF orientations 5-8 turn the picture a quarter, so swap. */
export function photoAspect(item: Pick<ImageListItem, 'width' | 'height' | 'orientation'>): number {
  const { width, height, orientation } = item;
  if (!width || !height || width <= 0 || height <= 0) return 1;
  const a = orientation >= 5 && orientation <= 8 ? height / width : width / height;
  // Clamp panoramas and slivers so one photo can't take a whole row or vanish.
  return Math.min(3, Math.max(1 / 3, a));
}

export interface JustifiedRow<T> {
  items: { item: T; width: number }[];
  height: number;
}

/**
 * Justified rows (fix item 64): photos keep their real shape and each full row exactly fills
 * `containerWidth`. Photos are added to a row until it would be at most `targetHeight` tall;
 * the last, unfilled row keeps `targetHeight` instead of being stretched.
 */
export function justifyRows<T>(
  items: readonly T[],
  aspectOf: (item: T) => number,
  containerWidth: number,
  targetHeight: number,
  gap = GAP,
): JustifiedRow<T>[] {
  if (containerWidth <= 0) return [];
  const rows: JustifiedRow<T>[] = [];
  let row: T[] = [];
  let aspectSum = 0;
  const flush = (full: boolean) => {
    if (row.length === 0) return;
    const free = containerWidth - gap * (row.length - 1);
    const height = full ? free / aspectSum : Math.min(targetHeight, free / aspectSum);
    rows.push({ items: row.map((item) => ({ item, width: aspectOf(item) * height })), height });
    row = [];
    aspectSum = 0;
  };
  for (const item of items) {
    row.push(item);
    aspectSum += aspectOf(item);
    const free = containerWidth - gap * (row.length - 1);
    if (free / aspectSum <= targetHeight) flush(true);
  }
  flush(false);
  return rows;
}
