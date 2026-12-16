import { describe, expect, it } from 'vitest';
import { formatRelativeDate } from './relativeDate.ts';

const NOW = new Date('2026-06-10T15:00:00');

describe('formatRelativeDate', () => {
  it('labels today', () => {
    expect(formatRelativeDate('2026-06-10T04:02:01.000Z', NOW)).toBe('Today');
  });

  it('labels yesterday', () => {
    expect(formatRelativeDate('2026-06-09T10:00:00', NOW)).toBe('Yesterday');
  });

  it('uses short month/day within the same year', () => {
    expect(formatRelativeDate('2026-05-30T10:00:00', NOW)).toBe('May 30');
  });

  it('appends the year for other years', () => {
    expect(formatRelativeDate('2025-12-01T10:00:00', NOW)).toBe('Dec 1, 2025');
  });

  it('returns empty string for junk input', () => {
    expect(formatRelativeDate('not-a-date', NOW)).toBe('');
  });
});
