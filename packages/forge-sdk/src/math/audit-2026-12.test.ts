// Bug audit 2026-12-09: exact-mode poles, unsafe integer literals, reversed payment ranges.

import { describe, expect, it } from 'vitest';
import { calculate } from './calculate';

describe('exact mode', () => {
  it('tan(pi/2) and 1/cos(pi/2) are errors, not ~1.6e16', () => {
    for (const src of ['tan(pi/2)', '1/cos(pi/2)', 'tan(3pi/2)']) {
      const r = calculate(src, { exact: true });
      expect(r.ok, src).toBe(false);
    }
    // the same in degrees mode already was
    expect(calculate('tan(90)', { exact: true, angle: 'deg' }).ok).toBe(false);
  });

  it('ordinary answers stay exact', () => {
    expect(calculate('tan(pi/3)', { exact: true })).toMatchObject({ ok: true, text: '√3' });
    expect(calculate('1/3 + 1/6', { exact: true })).toMatchObject({ ok: true, text: '1/2' });
    expect(calculate('2^53 + 1', { exact: true })).toMatchObject({ ok: true, text: '9007199254740993' });
  });

  it('a literal past 2^53 is not shown as an exact integer', () => {
    const r = calculate('123456789012345678*10', { exact: true });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.text).not.toBe('1234567890123456800');
  });
});

describe('finance', () => {
  it('sumint / sumprn with k1 > k2 is an error, not 0', () => {
    expect(calculate('sumint(5,3,6,10000,-860.66,12)').ok).toBe(false);
    expect(calculate('sumprn(5,3,6,10000,-860.66,12)').ok).toBe(false);
    expect(calculate('sumint(1,12,6,10000,-860.66,12)').ok).toBe(true);
  });
});
