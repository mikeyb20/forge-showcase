import { describe, expect, test } from 'vitest';
import { shuffle, type RNG } from './shuffleEngine.ts';

function seededRng(seed: number): RNG {
  let s = seed >>> 0;
  return () => {
    s = Math.imul(s, 1664525) + 1013904223;
    s = s >>> 0;
    return s / 0x100000000;
  };
}

describe('shuffle', () => {
  test('returns [] for length 0', () => {
    expect(shuffle(0)).toEqual([]);
  });

  test('returns [0] for length 1', () => {
    expect(shuffle(1)).toEqual([0]);
  });

  test('preserves length', () => {
    expect(shuffle(10).length).toBe(10);
  });

  test('contains no duplicates', () => {
    const result = shuffle(20);
    expect(new Set(result).size).toBe(20);
  });

  test('contains exactly 0..n-1', () => {
    const result = shuffle(20);
    const sorted = [...result].sort((a, b) => a - b);
    expect(sorted).toEqual(Array.from({ length: 20 }, (_, i) => i));
  });

  test('deterministic with seeded rng', () => {
    const a = shuffle(15, { rng: seededRng(42) });
    const b = shuffle(15, { rng: seededRng(42) });
    expect(a).toEqual(b);
  });

  test('different seeds produce different arrays', () => {
    const a = shuffle(15, { rng: seededRng(1) });
    const b = shuffle(15, { rng: seededRng(2) });
    expect(a).not.toEqual(b);
  });

  test('keepIndex moves target to position 0', () => {
    const result = shuffle(10, { keepIndex: 7, rng: seededRng(1) });
    expect(result[0]).toBe(7);
    expect(new Set(result).size).toBe(10);
  });

  test('keepIndex out of range is ignored and does not throw', () => {
    const result = shuffle(5, { keepIndex: 99, rng: seededRng(1) });
    expect(result.length).toBe(5);
    expect(new Set(result).size).toBe(5);
    const sorted = [...result].sort((a, b) => a - b);
    expect(sorted).toEqual([0, 1, 2, 3, 4]);
  });

  test('keepIndex 0 is a no-op when already at front', () => {
    const rng = seededRng(99);
    const withKeep = shuffle(8, { keepIndex: 0, rng });
    expect(withKeep[0]).toBe(0);
    expect(withKeep.length).toBe(8);
  });
});
