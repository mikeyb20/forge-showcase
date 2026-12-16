import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { foregroundStore, type PushedNotification } from './foregroundStore.ts';

const make = (title: string): PushedNotification => ({
  title,
  body: 'b',
  targetUrl: '/chat/1',
});

beforeEach(() => foregroundStore.set(null));
afterEach(() => foregroundStore.set(null));

describe('foregroundStore', () => {
  test('get returns null after reset', () => {
    expect(foregroundStore.get()).toBeNull();
  });

  test('set then get round-trips the value', () => {
    const p = make('hello');
    foregroundStore.set(p);
    expect(foregroundStore.get()).toEqual(p);
  });

  test('subscribe is invoked synchronously on every set', () => {
    const calls: (PushedNotification | null)[] = [];
    const unsub = foregroundStore.subscribe((n) => calls.push(n));
    foregroundStore.set(make('a'));
    foregroundStore.set(null);
    foregroundStore.set(make('b'));
    expect(calls.map((n) => n?.title ?? null)).toEqual(['a', null, 'b']);
    unsub();
  });

  test('unsubscribe stops further callbacks', () => {
    let count = 0;
    const unsub = foregroundStore.subscribe(() => {
      count += 1;
    });
    foregroundStore.set(make('x'));
    unsub();
    foregroundStore.set(make('y'));
    expect(count).toBe(1);
  });

  test('multiple subscribers all receive updates', () => {
    let a = 0;
    let b = 0;
    const ua = foregroundStore.subscribe(() => {
      a += 1;
    });
    const ub = foregroundStore.subscribe(() => {
      b += 1;
    });
    foregroundStore.set(make('z'));
    expect(a).toBe(1);
    expect(b).toBe(1);
    ua();
    ub();
  });
});
