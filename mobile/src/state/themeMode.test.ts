import { describe, expect, test } from 'vitest';
import { resolveThemeMode } from './themeMode.ts';

describe('resolveThemeMode', () => {
  test("explicit 'dark' ignores system", () => {
    expect(resolveThemeMode('dark', 'light')).toBe('dark');
    expect(resolveThemeMode('dark', null)).toBe('dark');
  });
  test("explicit 'light' ignores system", () => {
    expect(resolveThemeMode('light', 'dark')).toBe('light');
  });
  test("'system' follows the OS scheme when light", () => {
    expect(resolveThemeMode('system', 'light')).toBe('light');
  });
  test("'system' is dark for dark/null/undefined", () => {
    expect(resolveThemeMode('system', 'dark')).toBe('dark');
    expect(resolveThemeMode('system', null)).toBe('dark');
    expect(resolveThemeMode('system', undefined)).toBe('dark');
  });
});
