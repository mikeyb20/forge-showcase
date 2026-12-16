import { describe, expect, test } from 'vitest';
import { formatTrackTime as formatTrackDuration, trackTitle as formatTrackTitle } from '@forge/sdk';
import { formatPlaylistSubtitle, formatTrackSubtitle } from './playerLabels.ts';

// Track title and m:ss come from @forge/sdk (one home with the web player). These
// cases pin what the phone screens show through them.

describe('formatTrackTitle', () => {
  test('returns title when present', () => {
    expect(formatTrackTitle({ title: 'Foo', filename: 'a.mp3' })).toBe('Foo');
  });

  test('falls back to the filename without its extension when title is null (same as web)', () => {
    expect(formatTrackTitle({ title: null, filename: 'a.mp3' })).toBe('a');
  });

  test('falls back to the filename when title is empty/whitespace', () => {
    expect(formatTrackTitle({ title: '   ', filename: 'Low Tide.Engine.flac' })).toBe('Low Tide.Engine');
  });
});

describe('formatTrackSubtitle', () => {
  test('joins artist and album with em-dash', () => {
    expect(formatTrackSubtitle({ artist: 'A', album: 'B' })).toBe('A — B');
  });

  test('falls back to Unknown artist when both null', () => {
    expect(formatTrackSubtitle({ artist: null, album: null })).toBe('Unknown artist');
  });

  test('shows only artist when album is null', () => {
    expect(formatTrackSubtitle({ artist: 'Only', album: null })).toBe('Only');
  });

  test('treats whitespace-only as missing', () => {
    expect(formatTrackSubtitle({ artist: '   ', album: 'B' })).toBe('B');
  });
});

describe('formatPlaylistSubtitle', () => {
  test('singular track', () => {
    expect(formatPlaylistSubtitle({ track_count: 1, is_shared: false })).toBe('1 track');
  });

  test('plural tracks + Shared marker', () => {
    expect(formatPlaylistSubtitle({ track_count: 12, is_shared: true })).toBe(
      '12 tracks • Shared',
    );
  });

  test('zero tracks', () => {
    expect(formatPlaylistSubtitle({ track_count: 0, is_shared: false })).toBe('0 tracks');
  });
});

describe('formatTrackDuration', () => {
  test('formats short durations as m:ss', () => {
    expect(formatTrackDuration(65)).toBe('1:05');
    expect(formatTrackDuration(0)).toBe('0:00');
  });

  test('formats long durations as m:ss with no hour rollup', () => {
    expect(formatTrackDuration(7000)).toBe('116:40');
  });

  test('null / negative / non-finite renders placeholder', () => {
    expect(formatTrackDuration(null)).toBe('--:--');
    expect(formatTrackDuration(-1)).toBe('--:--');
    expect(formatTrackDuration(Number.POSITIVE_INFINITY)).toBe('--:--');
    expect(formatTrackDuration(NaN)).toBe('--:--');
  });
});
