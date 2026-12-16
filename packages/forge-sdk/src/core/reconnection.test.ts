import { describe, expect, test } from 'vitest';
import { backoffDelay } from './reconnection.ts';

describe('backoffDelay', () => {
  test('attempt 0 is base when rng returns 0', () => {
    expect(backoffDelay(0, { baseMs: 1000, jitter: 500, rng: () => 0 })).toBe(1000);
  });

  test('attempt 0 adds full jitter when rng returns ~1', () => {
    // rng must be strictly < 1, but 0.999 is close enough for arithmetic intent
    expect(backoffDelay(0, { baseMs: 1000, jitter: 500, rng: () => 0.999 })).toBeCloseTo(1499.5, 5);
  });

  test('doubles per attempt (rng=0)', () => {
    const opts = { baseMs: 1000, jitter: 0, rng: () => 0 };
    expect(backoffDelay(0, opts)).toBe(1000);
    expect(backoffDelay(1, opts)).toBe(2000);
    expect(backoffDelay(2, opts)).toBe(4000);
    expect(backoffDelay(3, opts)).toBe(8000);
  });

  test('caps at maxMs', () => {
    expect(backoffDelay(20, { baseMs: 1000, maxMs: 30000, jitter: 0, rng: () => 0 })).toBe(30000);
  });

  test('jitter is rng-driven and deterministic', () => {
    expect(backoffDelay(0, { baseMs: 1000, jitter: 1000, rng: () => 0.5 })).toBe(1500);
  });

  test('negative attempt clamps to 0', () => {
    expect(backoffDelay(-3, { baseMs: 1000, jitter: 0, rng: () => 0 })).toBe(1000);
  });

  test('respects custom baseMs', () => {
    expect(backoffDelay(2, { baseMs: 500, jitter: 0, rng: () => 0 })).toBe(2000);
  });

  test('jitter=0 is deterministic without providing rng', () => {
    expect(backoffDelay(3, { baseMs: 1000, jitter: 0 })).toBe(8000);
  });

  test('defaults: base 1000, max 30000, jitter 1000 with rng=0', () => {
    expect(backoffDelay(0, { rng: () => 0 })).toBe(1000);
    expect(backoffDelay(5, { rng: () => 0 })).toBe(30000); // 32000 capped
  });
});
