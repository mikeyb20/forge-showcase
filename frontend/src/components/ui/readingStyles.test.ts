import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';

// The reader's look lives in shared CSS, so these read the stylesheet itself.
const css = readFileSync(resolve(__dirname, '../../index.css'), 'utf8');

function rule(selector: string): string {
  const at = css.indexOf(`${selector} {`);
  expect(at, `${selector} rule`).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf('}', at));
}

describe('report reader styles', () => {
  test('AC-139 body 17 px, line height 1.7, at most about 68 characters a line', () => {
    const r = rule('.md-reading');
    expect(r).toContain('font-size: 17px;');
    expect(r).toContain('line-height: 1.7;');
    expect(r).toContain('max-width: 34em;'); // 34em is about 68 characters
  });

  test('AC-141 the reader uses the picked font: no font-family of its own, body uses the font variable', () => {
    expect(rule('.md-reading')).not.toContain('font-family');
    expect(rule('.md')).not.toContain('font-family');
    expect(css).toContain('font-family: var(--font-family-sans);');
    expect(css).toContain("[data-font='opendyslexic'] {");
  });
});
