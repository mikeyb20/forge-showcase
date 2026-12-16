import { describe, expect, test } from 'vitest';
import { TypingTracker } from './typingTracker.ts';

function makeTracker(initialTime = 1000, ttlMs?: number) {
  let time = initialTime;
  const tracker = new TypingTracker({
    now: () => time,
    ...(ttlMs !== undefined ? { ttlMs } : {}),
  });
  const advance = (ms: number) => {
    time += ms;
  };
  return { tracker, advance, setTime: (t: number) => { time = t; } };
}

describe('TypingTracker add', () => {
  test('inserts user with correct expiresAt', () => {
    const { tracker } = makeTracker(1000);
    tracker.add(42, 'alice');
    const active = tracker.getActive();
    expect(active).toHaveLength(1);
    expect(active[0]).toEqual({ userId: 42, username: 'alice', expiresAt: 6000 });
  });

  test('duplicate userId refreshes expiry (no dupe entry)', () => {
    const { tracker, advance } = makeTracker(1000);
    tracker.add(42, 'alice');
    advance(2000);
    tracker.add(42, 'alice');
    expect(tracker.size()).toBe(1);
    expect(tracker.getActive()[0]!.expiresAt).toBe(8000);
  });

  test('multiple distinct users coexist', () => {
    const { tracker } = makeTracker(1000);
    tracker.add(1, 'alice');
    tracker.add(2, 'bob');
    expect(tracker.size()).toBe(2);
  });
});

describe('TypingTracker remove', () => {
  test('drops user and returns true', () => {
    const { tracker } = makeTracker();
    tracker.add(1, 'alice');
    expect(tracker.remove(1)).toBe(true);
    expect(tracker.size()).toBe(0);
  });

  test('unknown user returns false; size unchanged', () => {
    const { tracker } = makeTracker();
    tracker.add(1, 'alice');
    expect(tracker.remove(99)).toBe(false);
    expect(tracker.size()).toBe(1);
  });
});

describe('TypingTracker cleanup', () => {
  test('removes expired entries and returns true', () => {
    const { tracker, advance } = makeTracker(1000);
    tracker.add(1, 'alice');
    tracker.add(2, 'bob');
    advance(5001); // past both expirations (1000 + 5000 = 6000; now = 6001)
    expect(tracker.cleanup()).toBe(true);
    expect(tracker.size()).toBe(0);
  });

  test('no expirations returns false', () => {
    const { tracker } = makeTracker(1000);
    tracker.add(1, 'alice');
    expect(tracker.cleanup()).toBe(false);
    expect(tracker.size()).toBe(1);
  });

  test('only expired entries are removed; fresh ones stay', () => {
    const { tracker, advance } = makeTracker(1000);
    tracker.add(1, 'alice');
    advance(3000); // alice expiresAt 6000; now 4000
    tracker.add(2, 'bob'); // bob expiresAt 9000
    advance(2500); // now 6500 — alice expired, bob still active
    expect(tracker.cleanup()).toBe(true);
    expect(tracker.getActive().map((u) => u.userId)).toEqual([2]);
  });
});

describe('TypingTracker getActive', () => {
  test('returns empty array when no users', () => {
    const { tracker } = makeTracker();
    expect(tracker.getActive()).toEqual([]);
  });

  test('returned array is a copy (mutation does not affect internal state)', () => {
    const { tracker } = makeTracker();
    tracker.add(1, 'alice');
    const snapshot = tracker.getActive();
    snapshot.pop();
    expect(tracker.size()).toBe(1);
  });
});

describe('TypingTracker clear', () => {
  test('empties the tracker', () => {
    const { tracker } = makeTracker();
    tracker.add(1, 'alice');
    tracker.add(2, 'bob');
    tracker.clear();
    expect(tracker.size()).toBe(0);
  });
});

describe('TypingTracker ttlMs option', () => {
  test('custom TTL is respected', () => {
    const { tracker } = makeTracker(1000, 2000);
    tracker.add(1, 'alice');
    expect(tracker.getActive()[0]!.expiresAt).toBe(3000);
  });
});
