import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BRAND, BRAND_ABOUT_POINTS, THEMES, THEME_NAMES, findBrandWord } from '@forge/sdk';

// AC-63 / NF-11 (phone): no brand word in any text the phone app can show or read aloud.
// Mobile tests run in plain Node (no renderer), so this scans every screen and component
// source plus app.json (app name, permission texts) for the forbidden words.
const MOBILE_ROOT = join(__dirname, '..', '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('brand words on the phone (AC-63)', () => {
  it('no source file in mobile/src contains a brand word', () => {
    const hits = sourceFiles(join(MOBILE_ROOT, 'src'))
      .map((f) => [relative(MOBILE_ROOT, f), findBrandWord(readFileSync(f, 'utf8'))] as const)
      .filter(([, word]) => word !== null);
    expect(hits).toEqual([]);
  });

  it('app.json (name, permission texts) has no brand word', () => {
    expect(findBrandWord(readFileSync(join(MOBILE_ROOT, 'app.json'), 'utf8'))).toBeNull();
  });

  it('the SDK data the phone renders (BRAND, About points, theme labels) has none', () => {
    const texts = [
      JSON.stringify(BRAND),
      ...BRAND_ABOUT_POINTS,
      ...THEME_NAMES.flatMap((n) => [THEMES[n].label, THEMES[n].description]),
    ];
    for (const t of texts) expect(findBrandWord(t)).toBeNull();
  });
});
