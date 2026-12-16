import { describe, expect, test } from 'vitest';
import { parseThemePreference } from './themePref.ts';

describe('parseThemePreference', () => {
  test('valid preferences pass through', () => {
    expect(parseThemePreference('dark')).toBe('dark');
    expect(parseThemePreference('light')).toBe('light');
    expect(parseThemePreference('system')).toBe('system');
  });

  test('unknown / null / undefined / empty falls back to system', () => {
    expect(parseThemePreference(null)).toBe('system');
    expect(parseThemePreference(undefined)).toBe('system');
    expect(parseThemePreference('bogus')).toBe('system');
    expect(parseThemePreference('')).toBe('system');
  });
});
