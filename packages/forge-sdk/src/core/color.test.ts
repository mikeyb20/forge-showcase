import { describe, expect, it } from 'vitest';
import { darkenHex, hexToRgb, mixHex } from './color.ts';

describe('hexToRgb', () => {
  it('reads #rrggbb and #rgb', () => {
    expect(hexToRgb('#5fd0a5')).toEqual([0x5f, 0xd0, 0xa5]);
    expect(hexToRgb('#abc')).toEqual([0xaa, 0xbb, 0xcc]);
    expect(hexToRgb(' 123456 ')).toEqual([0x12, 0x34, 0x56]);
  });
  it('ignores alpha in #rgba and #rrggbbaa', () => {
    // #rgba must expand the first three digits, not parse "f00f" as one number.
    expect(hexToRgb('#f00f')).toEqual([255, 0, 0]);
    expect(hexToRgb('#0f08')).toEqual([0, 255, 0]);
    expect(hexToRgb('#8fc3e422')).toEqual([0x8f, 0xc3, 0xe4]);
  });
  it('gives black for anything else', () => {
    expect(hexToRgb('nope')).toEqual([0, 0, 0]);
    expect(hexToRgb('#12345')).toEqual([0, 0, 0]);
    expect(hexToRgb('#12345g')).toEqual([0, 0, 0]);
    expect(hexToRgb('')).toEqual([0, 0, 0]);
  });
});

describe('darkenHex / mixHex', () => {
  it('darkens toward black', () => {
    expect(darkenHex('#ffffff', 0.5)).toBe('#808080');
    expect(darkenHex('#808080', 0.5)).toBe('#404040');
    expect(darkenHex('#0e1318', 0)).toBe('#0e1318');
    expect(darkenHex('#123456', 2)).toBe('#000000');
  });
  it('mixes two colours', () => {
    expect(mixHex('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(mixHex('#ff0000', '#0000ff', 1)).toBe('#0000ff');
    expect(mixHex('#ff0000', '#0000ff', -1)).toBe('#ff0000');
    expect(mixHex('#f00f', '#00f', 0)).toBe('#ff0000');
  });
});
