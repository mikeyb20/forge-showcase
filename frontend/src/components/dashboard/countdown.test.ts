import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { countdownText, daysUntil, msUntilNextMinute, parseLocalDate } from './countdown.ts';

// Pin a zone with DST so the boundary cases mean something on any machine.
const savedTz = process.env.TZ;
beforeAll(() => {
  process.env.TZ = 'America/Toronto';
});
afterAll(() => {
  process.env.TZ = savedTz;
});

describe('countdown arithmetic', () => {
  it('counts whole calendar days ahead, ignoring the time of day', () => {
    const now = new Date(2026, 11, 5, 23, 59); // Dec 5, 23:59 local
    expect(daysUntil(new Date(2026, 11, 24), now)).toBe(19);
    expect(countdownText('Holidays', '2026-12-24', now)).toBe('19 days until Holidays');
    expect(countdownText('Holidays', '2026-12-06', now)).toBe('1 day until Holidays');
  });

  it('says Today on the day itself, at any hour', () => {
    expect(countdownText(' Trip ', '2026-12-05', new Date(2026, 11, 5, 0, 0))).toBe('Today: Trip');
    expect(countdownText('Trip', '2026-12-05', new Date(2026, 11, 5, 23, 59))).toBe('Today: Trip');
  });

  it('shows nothing once the day has passed', () => {
    const now = new Date(2026, 11, 6, 0, 1);
    expect(daysUntil(new Date(2026, 11, 5), now)).toBe(-1);
    expect(countdownText('Trip', '2026-12-05', now)).toBeNull();
  });

  it('counts a DST change day as one day', () => {
    // Spring forward: 2026-03-08 has 23 hours in America/Toronto.
    const before = new Date(2026, 2, 7, 12, 0);
    const span = new Date(2026, 2, 9).getTime() - new Date(2026, 2, 7).getTime();
    expect(span).toBe(47 * 60 * 60 * 1000); // the zone really has DST here
    expect(countdownText('Exam', '2026-03-09', before)).toBe('2 days until Exam');
    // Fall back: 2026-11-01 has 25 hours.
    expect(daysUntil(new Date(2026, 10, 2), new Date(2026, 9, 31, 22, 0))).toBe(2);
    expect(countdownText('Exam', '2026-11-01', new Date(2026, 10, 1, 23, 30))).toBe('Today: Exam');
  });

  it('ignores an unset or invalid countdown', () => {
    const now = new Date(2026, 11, 5);
    expect(countdownText('', '2026-12-24', now)).toBeNull();
    expect(countdownText('Trip', '', now)).toBeNull();
    expect(countdownText('Trip', '2026-02-31', now)).toBeNull();
    expect(parseLocalDate('24/12/2026')).toBeNull();
  });

  it('aligns ticks to the next minute boundary', () => {
    expect(msUntilNextMinute(new Date(2026, 11, 5, 9, 41, 0, 0))).toBe(60_000);
    expect(msUntilNextMinute(new Date(2026, 11, 5, 9, 41, 59, 500))).toBe(500);
  });
});
