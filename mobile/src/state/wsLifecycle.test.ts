import { describe, expect, test } from 'vitest';
import {
  DEFAULT_GRACE_MS,
  INITIAL_WS_LIFECYCLE,
  onBackground,
  onForeground,
  onGraceExpired,
} from './wsLifecycle.ts';

describe('wsLifecycle state machine', () => {
  test('initial state is foreground + enabled + no deadline', () => {
    expect(INITIAL_WS_LIFECYCLE).toEqual({
      phase: 'foreground',
      wsEnabled: true,
      graceDeadlineMs: null,
    });
  });

  test('onBackground arms grace timer 30s out', () => {
    const next = onBackground(INITIAL_WS_LIFECYCLE, 1_000_000);
    expect(next.phase).toBe('background-grace');
    expect(next.wsEnabled).toBe(true);
    expect(next.graceDeadlineMs).toBe(1_000_000 + DEFAULT_GRACE_MS);
  });

  test('onBackground accepts custom graceMs', () => {
    const next = onBackground(INITIAL_WS_LIFECYCLE, 0, 500);
    expect(next.graceDeadlineMs).toBe(500);
  });

  test('onBackground while already in grace is idempotent', () => {
    const s1 = onBackground(INITIAL_WS_LIFECYCLE, 1000);
    const s2 = onBackground(s1, 5000);
    expect(s2).toBe(s1);
  });

  test('onForeground while in grace cancels deadline, returns to foreground', () => {
    const s1 = onBackground(INITIAL_WS_LIFECYCLE, 1000);
    const s2 = onForeground(s1);
    expect(s2.phase).toBe('foreground');
    expect(s2.wsEnabled).toBe(true);
    expect(s2.graceDeadlineMs).toBeNull();
  });

  test('onForeground after grace-expired re-enables WS', () => {
    const s1 = onBackground(INITIAL_WS_LIFECYCLE, 1000);
    const s2 = onGraceExpired(s1);
    expect(s2.wsEnabled).toBe(false);
    const s3 = onForeground(s2);
    expect(s3.phase).toBe('foreground');
    expect(s3.wsEnabled).toBe(true);
    expect(s3.graceDeadlineMs).toBeNull();
  });

  test('onGraceExpired in foreground is no-op', () => {
    expect(onGraceExpired(INITIAL_WS_LIFECYCLE)).toBe(INITIAL_WS_LIFECYCLE);
  });

  test('onGraceExpired in grace closes the WS', () => {
    const s1 = onBackground(INITIAL_WS_LIFECYCLE, 1000);
    const s2 = onGraceExpired(s1);
    expect(s2.phase).toBe('background-closed');
    expect(s2.wsEnabled).toBe(false);
    expect(s2.graceDeadlineMs).toBeNull();
  });
});
