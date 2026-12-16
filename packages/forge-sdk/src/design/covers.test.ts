import { describe, expect, it } from 'vitest';
import {
  COVER_INK, COVER_SHADES, COVER_SHADE_COUNT, coverInitials, coverKey, coverShade, isCoverKey,
} from './covers';

// WCAG 2.x contrast for #rrggbb colours (same formula as tokens.test.ts).
function luminance(hex: string): number {
  const lin = (i: number): number => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(1) + 0.7152 * lin(3) + 0.0722 * lin(5);
}
function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
const hue = (id: string): string => id.split('-')[0]!;

describe('fix 54: cover shades', () => {
  it('has 12 shades: six hues, a deep and a light tone of each', () => {
    expect(COVER_SHADE_COUNT).toBe(12);
    const hues = new Set(COVER_SHADES.map((s) => hue(s.id)));
    expect([...hues].sort()).toEqual(['copper', 'navy', 'olive', 'plum', 'slate', 'teal']);
    expect(new Set(COVER_SHADES.map((s) => s.id)).size).toBe(12);
    expect(new Set(COVER_SHADES.map((s) => s.color)).size).toBe(12);
    expect(COVER_SHADES[0]!.color).toBe('#1b365d'); // brand navy first
  });

  it.each(COVER_SHADES.map((s) => [s.id, s] as const))(
    '%s: white initials pass 4.5:1 on both gradient ends',
    (_id, s) => {
      expect(contrast(COVER_INK, s.color)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(COVER_INK, s.colorDeep)).toBeGreaterThanOrEqual(4.5);
      expect(s.colorDeep).toMatch(/^#[0-9a-f]{6}$/);
    },
  );

  it('12 items in creation order (shades 0..11) never put the same hue side by side', () => {
    for (let i = 1; i < COVER_SHADE_COUNT; i++) {
      expect(hue(COVER_SHADES[i]!.id)).not.toBe(hue(COVER_SHADES[i - 1]!.id));
    }
  });

  it('coverShade falls back to shade 0 for missing or out-of-range values', () => {
    expect(coverShade(3)).toBe(COVER_SHADES[3]);
    expect(coverShade(undefined)).toBe(COVER_SHADES[0]);
    expect(coverShade(null)).toBe(COVER_SHADES[0]);
    expect(coverShade(12)).toBe(COVER_SHADES[0]);
    expect(coverShade(-1)).toBe(COVER_SHADES[0]);
    expect(coverShade(2.5)).toBe(COVER_SHADES[0]);
  });
});

describe('fix 54: coverInitials', () => {
  it.each([
    ['Forge', 'F'],
    ['Arcane Industry', 'AI'],
    ['poker-trainer', 'PT'],
    ['arcane_industry', 'AI'],
    ['  garage   workshop plans ', 'GW'],
    ['ember lane EP', 'EL'],
    ['2026 mixtape', '2M'],
    ['élan vital', 'ÉV'],
    ['🎵 Morning focus', 'MF'],
    ['', '#'],
    ['---', '#'],
  ])('%j -> %s', (name, want) => {
    expect(coverInitials(name)).toBe(want);
  });
});

describe('fix 54: coverKey', () => {
  it('uses the id for projects, playlists and folders', () => {
    expect(coverKey({ id: 42 })).toBe('42');
    expect(coverKey({ id: '7' })).toBe('7');
  });

  it('hashes artist + album, ignoring case and outer spaces', () => {
    const k = coverKey({ artist: 'AC/DC', album: 'Back in Black' });
    expect(k).toMatch(/^al-[0-9a-f]{14}$/);
    expect(coverKey({ artist: ' ac/dc ', album: 'BACK IN BLACK' })).toBe(k);
    expect(coverKey({ artist: 'AC/DC', album: 'Highway to Hell' })).not.toBe(k);
    // artist/album boundary matters
    expect(coverKey({ artist: 'ab', album: 'c' })).not.toBe(coverKey({ artist: 'a', album: 'bc' }));
    expect(isCoverKey(k)).toBe(true);
  });

  it('is stable across runs (web and phone must agree)', () => {
    expect(coverKey({ artist: 'Unknown artist', album: 'Unknown album' })).toBe(
      coverKey({ artist: 'unknown artist', album: 'unknown album' }),
    );
    expect(coverKey({ artist: 'x', album: 'y' })).toMatchInlineSnapshot(`"al-1549bb2559d0da"`);
  });

  it('isCoverKey follows the server rule', () => {
    expect(isCoverKey('12')).toBe(true);
    expect(isCoverKey('a b')).toBe(false);
    expect(isCoverKey('a/b')).toBe(false);
    expect(isCoverKey('')).toBe(false);
    expect(isCoverKey('k'.repeat(65))).toBe(false);
  });
});
