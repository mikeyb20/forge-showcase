/**
 * Reorder a queue item from `from` to `to`. Returns a new array; the input is
 * never mutated. Out-of-bounds or `from === to` returns a defensive clone.
 */
export function moveItem<T>(arr: readonly T[], from: number, to: number): T[] {
  const n = arr.length;
  const inRange = (i: number) => i >= 0 && i < n;
  if (!inRange(from) || !inRange(to) || from === to) {
    return [...arr];
  }
  const result = [...arr];
  const [item] = result.splice(from, 1);
  result.splice(to, 0, item as T);
  return result;
}

/**
 * After a `moveItem(arr, from, to)` reorder, return the new index of the
 * currently playing item. Pure: callers pass the *prior* `currentIndex`,
 * receive the *new* index. Validity of `from`/`to` is the caller's concern;
 * out-of-range inputs simply degrade to "no change."
 */
export function adjustQueueIndex(
  currentIndex: number,
  from: number,
  to: number,
): number {
  if (from === to) return currentIndex;
  if (currentIndex === from) return to;
  if (from < currentIndex && to >= currentIndex) return currentIndex - 1;
  if (from > currentIndex && to <= currentIndex) return currentIndex + 1;
  return currentIndex;
}

/**
 * Shuffle-order upkeep. A shuffle order is a permutation of queue indices
 * (`order[pos]` = queue index played at shuffle position `pos`). When the queue
 * itself changes, the order must be rewritten or it points at the wrong tracks.
 */

/**
 * A track was inserted into the queue at index `at`. Shift every queue index at
 * or after `at` up by one and schedule the new track right after shuffle
 * position `afterPos` (so "Play next" plays next in shuffle mode too).
 */
export function insertIntoOrder(order: readonly number[], afterPos: number, at: number): number[] {
  const shifted = order.map((i) => (i >= at ? i + 1 : i));
  const pos = Math.max(0, Math.min(afterPos + 1, shifted.length));
  shifted.splice(pos, 0, at);
  return shifted;
}

/** The queue item at `from` moved to `to`; remap every index in the order. */
export function remapOrderForMove(order: readonly number[], from: number, to: number): number[] {
  return order.map((i) => adjustQueueIndex(i, from, to));
}
