import { describe, expect, test } from 'vitest';
import { adjustQueueIndex, insertIntoOrder, moveItem, remapOrderForMove } from './queueOrder.ts';

describe('moveItem', () => {
  test('moves item forward', () => {
    expect(moveItem(['a', 'b', 'c', 'd'], 1, 3)).toEqual(['a', 'c', 'd', 'b']);
  });

  test('moves item backward', () => {
    expect(moveItem(['a', 'b', 'c', 'd'], 3, 0)).toEqual(['d', 'a', 'b', 'c']);
  });

  test('from === to returns a defensive clone', () => {
    const input = ['a', 'b', 'c'];
    const result = moveItem(input, 1, 1);
    expect(result).toEqual(input);
    expect(result).not.toBe(input);
  });

  test('out-of-bounds from returns a clone', () => {
    expect(moveItem(['a', 'b'], -1, 0)).toEqual(['a', 'b']);
    expect(moveItem(['a', 'b'], 5, 0)).toEqual(['a', 'b']);
  });

  test('out-of-bounds to returns a clone', () => {
    expect(moveItem(['a', 'b'], 0, 5)).toEqual(['a', 'b']);
    expect(moveItem(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
  });

  test('empty array returns empty array', () => {
    expect(moveItem<string>([], 0, 0)).toEqual([]);
  });
});

describe('adjustQueueIndex', () => {
  test('dragged playing item lands on its new position', () => {
    expect(adjustQueueIndex(1, 1, 4)).toBe(4);
    expect(adjustQueueIndex(3, 3, 0)).toBe(0);
  });

  test('drag forward past current decrements current', () => {
    // queue [a,b,c,d,e], current=2 (c). Move 0→4: [b,c,d,e,a]. c is now at 1.
    expect(adjustQueueIndex(2, 0, 4)).toBe(1);
  });

  test('drag back past current increments current', () => {
    // queue [a,b,c,d,e], current=2 (c). Move 4→0: [e,a,b,c,d]. c is now at 3.
    expect(adjustQueueIndex(2, 4, 0)).toBe(3);
  });

  test('drag entirely before current is a no-op', () => {
    expect(adjustQueueIndex(5, 0, 2)).toBe(5);
  });

  test('drag entirely after current is a no-op', () => {
    expect(adjustQueueIndex(2, 5, 7)).toBe(2);
  });

  test('from === to keeps current unchanged', () => {
    expect(adjustQueueIndex(3, 2, 2)).toBe(3);
  });

  test('drag from before to land on current decrements', () => {
    // queue [a,b,c], current=2 (c). Move 1→2: [a,c,b]. c is now at 1.
    expect(adjustQueueIndex(2, 1, 2)).toBe(1);
  });

  test('drag from after to land on current increments', () => {
    // queue [a,b,c], current=0 (a). Move 2→0: [c,a,b]. a is now at 1.
    expect(adjustQueueIndex(0, 2, 0)).toBe(1);
  });
});

describe('insertIntoOrder', () => {
  test('shifts later indices and schedules the new one right after the current position', () => {
    // queue [A B C D], order plays C, A, D, B; now at pos 0 (C, queue idx 2).
    // Insert X at queue idx 3 (right after C): D→4, B stays 1.
    expect(insertIntoOrder([2, 0, 3, 1], 0, 3)).toEqual([2, 3, 0, 4, 1]);
  });

  test('inserting at the front shifts everything', () => {
    expect(insertIntoOrder([1, 0], 1, 0)).toEqual([2, 1, 0]);
  });

  test('clamps an out-of-range position to the end', () => {
    expect(insertIntoOrder([0], 5, 1)).toEqual([0, 1]);
  });

  test('result is still a permutation of the new queue', () => {
    const out = insertIntoOrder([4, 2, 0, 3, 1], 2, 2);
    expect([...out].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5]);
  });
});

describe('remapOrderForMove', () => {
  test('follows each track to its new slot', () => {
    // queue [A B C D] → move A (0) to 2 → [B C A D]
    // order [A, D, B, C] = [0, 3, 1, 2] → [2, 3, 0, 1]
    expect(remapOrderForMove([0, 3, 1, 2], 0, 2)).toEqual([2, 3, 0, 1]);
  });

  test('no-op move returns the same indices', () => {
    expect(remapOrderForMove([1, 0, 2], 1, 1)).toEqual([1, 0, 2]);
  });
});
