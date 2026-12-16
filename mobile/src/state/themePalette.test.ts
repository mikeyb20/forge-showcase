import { describe, expect, test } from 'vitest';
import { THEME_NAMES, THEMES } from '@forge/sdk';
import { paletteSwatches } from './themePalette.ts';

describe('paletteSwatches', () => {
  test('returns surface, accent, secondary accent and text in order', () => {
    expect(paletteSwatches('night-forge', 'dark').map((s) => s.key)).toEqual([
      'surface',
      'accent',
      'accentSecondary',
      'text',
    ]);
  });

  test('colours come from the requested mode of the requested palette', () => {
    for (const name of THEME_NAMES) {
      for (const mode of ['dark', 'light'] as const) {
        const c = THEMES[name][mode];
        expect(paletteSwatches(name, mode).map((s) => s.color)).toEqual([
          c.surfacePrimary,
          c.accent,
          c.accentSecondary,
          c.textPrimary,
        ]);
      }
    }
  });

  test('dark and light previews differ', () => {
    expect(paletteSwatches('dusk-paper', 'dark')[0]!.color).not.toBe(
      paletteSwatches('dusk-paper', 'light')[0]!.color,
    );
  });
});
