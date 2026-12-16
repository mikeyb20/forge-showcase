import { describe, it, expect } from 'vitest';
import { ACTIVITY_RANGES, DEFAULT_ACTIVITY_RANGE, activityRangeFrom } from './activityRange.ts';

describe('activity ranges (AC-108)', () => {
  const now = new Date(2026, 11, 8, 15, 30, 0); // local 2026-12-08 15:30

  it('AC-108: offers Today, 7 days, 30 days, 3 months, 12 months, All and defaults to 30 days', () => {
    expect(ACTIVITY_RANGES.map(r => r.label)).toEqual(['Today', '7 days', '30 days', '3 months', '12 months', 'All']);
    expect(DEFAULT_ACTIVITY_RANGE).toBe('30d');
  });

  it('AC-108: Today starts at local midnight', () => {
    expect(activityRangeFrom('today', now)).toBe(new Date(2026, 11, 8).toISOString());
  });

  it('AC-108: 7 and 30 days are rolling', () => {
    expect(Date.parse(activityRangeFrom('7d', now)!)).toBe(now.getTime() - 7 * 86_400_000);
    expect(Date.parse(activityRangeFrom('30d', now)!)).toBe(now.getTime() - 30 * 86_400_000);
  });

  it('AC-108: months step back by calendar months, clamped to month end', () => {
    expect(activityRangeFrom('3m', now)).toBe(new Date(2026, 8, 8, 15, 30).toISOString());
    expect(activityRangeFrom('12m', now)).toBe(new Date(2025, 11, 8, 15, 30).toISOString());
    const may31 = new Date(2026, 4, 31, 9, 0);
    expect(activityRangeFrom('3m', may31)).toBe(new Date(2026, 1, 28, 9, 0).toISOString());
  });

  it('AC-108: All has no lower bound', () => {
    expect(activityRangeFrom('all', now)).toBeUndefined();
  });
});
