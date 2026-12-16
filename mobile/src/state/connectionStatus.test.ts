import { describe, expect, test } from 'vitest';
import { deriveConnectionStatus } from './connectionStatus.ts';

describe('deriveConnectionStatus', () => {
  test('isConnected=true returns online regardless of since/now', () => {
    expect(deriveConnectionStatus(true, null, 0)).toBe('online');
    expect(deriveConnectionStatus(true, 0, 999_999)).toBe('online');
  });

  test('isConnected=false with null disconnectedSinceMs returns online (not yet observed)', () => {
    expect(deriveConnectionStatus(false, null, 1000)).toBe('online');
  });

  test('elapsed < 3s → online (transient grace)', () => {
    expect(deriveConnectionStatus(false, 0, 2_999)).toBe('online');
  });

  test('elapsed exactly 3s → reconnecting', () => {
    expect(deriveConnectionStatus(false, 0, 3_000)).toBe('reconnecting');
  });

  test('elapsed 5s → reconnecting', () => {
    expect(deriveConnectionStatus(false, 0, 5_000)).toBe('reconnecting');
  });

  test('elapsed exactly 10s → offline', () => {
    expect(deriveConnectionStatus(false, 0, 10_000)).toBe('offline');
  });

  test('elapsed 60s → offline', () => {
    expect(deriveConnectionStatus(false, 0, 60_000)).toBe('offline');
  });

  test('custom thresholds: yellowAfterMs=100, redAfterMs=200', () => {
    const opts = { yellowAfterMs: 100, redAfterMs: 200 };
    expect(deriveConnectionStatus(false, 0, 99, opts)).toBe('online');
    expect(deriveConnectionStatus(false, 0, 100, opts)).toBe('reconnecting');
    expect(deriveConnectionStatus(false, 0, 199, opts)).toBe('reconnecting');
    expect(deriveConnectionStatus(false, 0, 200, opts)).toBe('offline');
  });
});
