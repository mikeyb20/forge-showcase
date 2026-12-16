import { describe, expect, it } from 'vitest';
import { formatTrackTime, trackTitle } from './trackLabels.ts';

describe('trackTitle', () => {
  it('prefers the trimmed tag title', () => {
    expect(trackTitle({ title: '  Copper Sky ', filename: 'a.mp3' })).toBe('Copper Sky');
  });
  it('falls back to the filename without its extension', () => {
    expect(trackTitle({ title: null, filename: 'Low Tide.Engine.flac' })).toBe('Low Tide.Engine');
    expect(trackTitle({ title: '   ', filename: '3-song.mp3' })).toBe('3-song');
    expect(trackTitle({ filename: 'no-extension' })).toBe('no-extension');
  });
  it('never returns an empty string for an extension-only name', () => {
    expect(trackTitle({ title: null, filename: '.flac' })).toBe('.flac');
  });
});

describe('formatTrackTime', () => {
  it('formats m:ss, flooring partial seconds', () => {
    expect(formatTrackTime(0)).toBe('0:00');
    expect(formatTrackTime(61.9)).toBe('1:01');
    expect(formatTrackTime(65)).toBe('1:05');
    expect(formatTrackTime(3725)).toBe('62:05');
  });
  it('uses the fallback for unknown values', () => {
    expect(formatTrackTime(null)).toBe('--:--');
    expect(formatTrackTime(undefined)).toBe('--:--');
    expect(formatTrackTime(Number.NaN)).toBe('--:--');
    expect(formatTrackTime(Number.POSITIVE_INFINITY)).toBe('--:--');
    expect(formatTrackTime(-1)).toBe('--:--');
    expect(formatTrackTime(Number.NaN, '0:00')).toBe('0:00');
  });
});
