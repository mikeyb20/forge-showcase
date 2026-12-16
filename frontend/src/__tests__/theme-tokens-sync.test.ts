/// <reference types="node" />
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderThemeCss, renderAuxCss } from '@forge/sdk';

const START = '/* THEME:GENERATED:START';   // prefix match (marker has trailing prose)
const END = '/* THEME:GENERATED:END */';
const AUX_START = '/* THEME:AUX:GENERATED:START';
const AUX_END = '/* THEME:AUX:GENERATED:END */';

// Anchor on the frontend workspace root (cwd under `vitest run`) rather than import.meta.url:
// importing @forge/sdk routes this module through Vite's web transform, where import.meta.url
// becomes a non-file URL under jsdom.
function readCss(): string {
  return readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');
}

// region = everything after the START comment's own line, up to the END marker.
function markedRegion(css: string, start: string, end: string): string {
  const startMarker = css.indexOf(start);
  const endMarker = css.indexOf(end);
  expect(startMarker).toBeGreaterThanOrEqual(0);
  expect(endMarker).toBeGreaterThan(startMarker);
  const regionStart = css.indexOf('\n', startMarker) + 1;
  return css.slice(regionStart, endMarker).trim();
}

describe('index.css token region stays in sync with @forge/sdk tokens', () => {
  it('the marked @theme/.light region equals renderThemeCss()', () => {
    expect(markedRegion(readCss(), START, END)).toBe(renderThemeCss());
  });

  it('the marked AUX region equals renderAuxCss()', () => {
    expect(markedRegion(readCss(), AUX_START, AUX_END)).toBe(renderAuxCss());
  });
});
