import { describe, expect, test } from 'vitest';
import { nextTrack, prevTrack, shouldStartCrossfade } from './queueEngine.ts';

describe('nextTrack', () => {
  test('returns null on empty queue', () => {
    expect(nextTrack(0, 0, 'off')).toBeNull();
    expect(nextTrack(0, 0, 'all')).toBeNull();
    expect(nextTrack(0, 0, 'one')).toBeNull();
  });

  test('advances within queue', () => {
    expect(nextTrack(0, 3, 'off')).toBe(1);
    expect(nextTrack(1, 3, 'off')).toBe(2);
  });

  test('at end with repeat off stops', () => {
    expect(nextTrack(2, 3, 'off')).toBeNull();
  });

  test('at end with repeat all wraps to 0', () => {
    expect(nextTrack(2, 3, 'all')).toBe(0);
  });

  test('repeat one behaves like repeat off at end', () => {
    expect(nextTrack(2, 3, 'one')).toBeNull();
  });

  test('single-item queue with repeat off stops', () => {
    expect(nextTrack(0, 1, 'off')).toBeNull();
  });

  test('single-item queue with repeat all wraps to itself', () => {
    expect(nextTrack(0, 1, 'all')).toBe(0);
  });
});

describe('prevTrack', () => {
  test('returns null on empty queue', () => {
    expect(prevTrack(0, 0, 'off')).toBeNull();
    expect(prevTrack(0, 0, 'all')).toBeNull();
  });

  test('at start with repeat off stops', () => {
    expect(prevTrack(0, 3, 'off')).toBeNull();
  });

  test('at start with repeat all wraps to last', () => {
    expect(prevTrack(0, 3, 'all')).toBe(2);
  });

  test('steps back within queue', () => {
    expect(prevTrack(2, 3, 'off')).toBe(1);
    expect(prevTrack(1, 3, 'off')).toBe(0);
  });
});

describe('shouldStartCrossfade', () => {
  const s = (currentTime: number, duration = 200, isPlaying = true) => ({
    isPlaying,
    currentTime,
    duration,
  });

  test('fires once the remaining time is within the fade', () => {
    expect(shouldStartCrossfade(s(194), 6)).toBe(true);
    expect(shouldStartCrossfade(s(193.9), 6)).toBe(false);
  });

  test('off when crossfade is 0 or playback is paused', () => {
    expect(shouldStartCrossfade(s(199), 0)).toBe(false);
    expect(shouldStartCrossfade(s(199, 200, false), 6)).toBe(false);
  });

  test('skips tracks too short to fade and unknown durations', () => {
    expect(shouldStartCrossfade(s(9, 12), 6)).toBe(false);
    expect(shouldStartCrossfade(s(0, 0), 6)).toBe(false);
    expect(shouldStartCrossfade(s(0, Infinity), 6)).toBe(false);
  });
});
