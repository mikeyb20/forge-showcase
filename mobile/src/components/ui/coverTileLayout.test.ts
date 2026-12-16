import { describe, expect, it } from 'vitest';
import { coverTileLayout, COVER_TILE_DETAIL_MIN } from './coverTileLayout.ts';

describe('fix 70: phone CoverTile layout', () => {
  it('row icons: centred larger initials, no type word, no repick button', () => {
    const l = coverTileLayout(44, true);
    expect(l.initialsInset).toBeNull();
    expect(l.initialsSize).toBe(Math.round(44 * 0.38));
    expect(l.repick).toBeNull();
    expect(l.radius).toBe(8);
  });

  it('header tiles: initials top-left, type word, repick button', () => {
    const l = coverTileLayout(128, true);
    expect(l.initialsInset).toBe(Math.round(128 * 0.09));
    expect(l.initialsSize).toBe(Math.round(128 * 0.26));
    expect(l.typeSize).toBeGreaterThanOrEqual(9);
    expect(l.repick).toEqual({ size: 32, inset: 6 });
    expect(l.radius).toBe(12);
  });

  it('showType=false centres the initials at any size', () => {
    expect(coverTileLayout(200, false).initialsInset).toBeNull();
  });

  it('the hat matches the web tile (62% wide, hanging off bottom-right)', () => {
    const l = coverTileLayout(100, true);
    expect(l.hat.width).toBeCloseTo(62);
    expect(l.hat.right).toBeCloseTo(-6);
    expect(l.hat.bottom).toBeCloseTo(-10);
  });

  it('the detail threshold is where the type word appears', () => {
    expect(coverTileLayout(COVER_TILE_DETAIL_MIN - 1, true).initialsInset).toBeNull();
    expect(coverTileLayout(COVER_TILE_DETAIL_MIN, true).initialsInset).not.toBeNull();
  });
});
