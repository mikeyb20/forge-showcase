import { describe, expect, test } from 'vitest';
import { GRID_MARGIN, GRID_ROW_HEIGHT, fitRows, greetingFor, MY_DAY_DUPLICATES } from './dashboardView.ts';

describe('dashboardView (fix 60)', () => {
  test('fix 60: greeting follows the local hour', () => {
    expect(greetingFor(new Date(2026, 11, 10, 5))).toBe('Good morning');
    expect(greetingFor(new Date(2026, 11, 10, 11, 59))).toBe('Good morning');
    expect(greetingFor(new Date(2026, 11, 10, 12))).toBe('Good afternoon');
    expect(greetingFor(new Date(2026, 11, 10, 18))).toBe('Good evening');
  });

  test('fix 60: widgets fit their content, never past the saved height or under the minimum', () => {
    const one = GRID_ROW_HEIGHT; // px that one row holds
    const two = 2 * GRID_ROW_HEIGHT + GRID_MARGIN;
    expect(fitRows(80, 0, 3)).toBe(1);
    expect(fitRows(one, 0, 3)).toBe(1);
    expect(fitRows(one + 1, 0, 3)).toBe(2);
    expect(fitRows(two, 0, 3)).toBe(2);
    expect(fitRows(5000, 0, 3)).toBe(3);
    expect(fitRows(10, 0, 3, 2)).toBe(2);
    expect(fitRows(0, 0, 3)).toBe(3); // not measured yet: saved height
  });

  test('fix 60: My day covers the calendar and to-dos widgets', () => {
    expect([...MY_DAY_DUPLICATES].sort()).toEqual(['calendar', 'todos']);
  });
});
