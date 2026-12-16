/// <reference types="node" />
// Fix 5: set_theme / set_font offer the server's copy of the theme and font names
// (server/src/services/assistant/AppearanceNames.h). This fails when that copy and the
// canonical lists here drift apart.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { FONT_NAMES, FONTS, THEME_NAMES, THEMES } from './tokens';

const HEADER = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../server/src/services/assistant/AppearanceNames.h');

/** The {"name", "Label"} rows of one std::array in the header. */
function rows(source: string, arrayName: string): [string, string][] {
  const start = source.indexOf(`${arrayName}{{`);
  expect(start).toBeGreaterThan(0);
  const body = source.slice(start, source.indexOf('}};', start));
  return [...body.matchAll(/\{"([^"]+)", "([^"]*)"\}/g)].map((m) => [m[1] ?? '', m[2] ?? '']);
}

describe('Fix 5: the assistant\'s theme and font names match the web app', () => {
  const source = readFileSync(HEADER, 'utf8');

  test('themes: same names, same order, same labels', () => {
    expect(rows(source, 'kThemes')).toEqual(THEME_NAMES.map((n) => [n, THEMES[n].label]));
  });

  test('fonts: same names, same order, same labels', () => {
    expect(rows(source, 'kFonts')).toEqual(FONT_NAMES.map((n) => [n, FONTS[n].label]));
  });

  test('modes are ThemeContext\'s light, dark and system', () => {
    expect(source).toContain('kModes{{"light", "dark", "system"}}');
  });
});
