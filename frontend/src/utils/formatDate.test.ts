import { describe, expect, test } from 'vitest';
import { formatDateTime, formatDay, formatRelative } from './formatDate.ts';

const NOW = new Date(2026, 11, 10, 15, 30, 0); // Dec 10 2026, 3:30 PM local

describe('fix item 53: formatRelative', () => {
  test('under a minute reads "just now"', () => {
    expect(formatRelative(new Date(NOW.getTime() - 20_000), NOW)).toBe('just now');
  });

  test('minutes, hours and days ago', () => {
    expect(formatRelative(new Date(NOW.getTime() - 5 * 60_000), NOW)).toBe('5 min ago');
    expect(formatRelative(new Date(NOW.getTime() - 2 * 3_600_000 - 59 * 60_000), NOW)).toBe('2 h ago');
    expect(formatRelative(new Date(NOW.getTime() - 3 * 86_400_000), NOW)).toBe('3 d ago');
  });

  test('a week or older shows the day, with the year only when it differs', () => {
    expect(formatRelative(new Date(2026, 11, 1, 9, 0), NOW)).toBe(formatDay(new Date(2026, 11, 1), NOW));
    expect(formatRelative(new Date(2026, 11, 1, 9, 0), NOW)).not.toMatch(/2026/);
    expect(formatRelative(new Date(2025, 5, 1), NOW)).toMatch(/2025/);
  });

  test('future times read "in …"', () => {
    expect(formatRelative(new Date(NOW.getTime() + 10 * 60_000), NOW)).toBe('in 10 min');
    expect(formatRelative(new Date(NOW.getTime() + 26 * 3_600_000), NOW)).toBe('in 1 d');
  });

  test('accepts ISO strings and epoch ms; missing or bad input gives ""', () => {
    expect(formatRelative(new Date(NOW.getTime() - 3_600_000).toISOString(), NOW)).toBe('1 h ago');
    expect(formatRelative(NOW.getTime() - 3_600_000, NOW)).toBe('1 h ago');
    expect(formatRelative(null, NOW)).toBe('');
    expect(formatRelative(undefined, NOW)).toBe('');
    expect(formatRelative('', NOW)).toBe('');
    expect(formatRelative('not a date', NOW)).toBe('');
  });
});

describe('fix item 53: absolute dates never show seconds', () => {
  test('formatDateTime has hours and minutes only', () => {
    const s = formatDateTime(new Date(2026, 11, 3, 14, 5, 42), NOW);
    expect(s).toMatch(/2:05|14:05/);
    expect(s).not.toMatch(/:42/);
    expect(s).not.toMatch(/2026/);
  });

  test('formatDateTime adds the year for another year', () => {
    expect(formatDateTime(new Date(2025, 0, 2, 8, 0), NOW)).toMatch(/2025/);
  });

  test('bad input gives ""', () => {
    expect(formatDateTime('nope', NOW)).toBe('');
    expect(formatDay(undefined, NOW)).toBe('');
  });
});
