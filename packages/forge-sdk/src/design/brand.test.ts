import { describe, it, expect } from 'vitest';
import { BRAND, BRAND_ABOUT_POINTS, BRAND_COLORS, findBrandWord } from './brand';
import { THEMES, THEME_NAMES } from './tokens';

// AC-63 / NF-11: no word from the incorporation kit in the brand data or theme labels.
describe('brand', () => {
  it('BRAND carries the product name only (D-37)', () => {
    expect(BRAND).toEqual({ product: 'Forge' });
  });

  it('no brand word anywhere in BRAND, the About points or any theme label', () => {
    const texts = [
      JSON.stringify(BRAND),
      ...BRAND_ABOUT_POINTS,
      ...THEME_NAMES.flatMap((n) => [THEMES[n].label, THEMES[n].description]),
    ];
    for (const t of texts) expect(findBrandWord(t)).toBeNull();
  });

  it('findBrandWord catches every forbidden word and the tagline', () => {
    expect(findBrandWord('by M Blachford')).not.toBeNull();
    expect(findBrandWord('Technical Solutions Inc.')).not.toBeNull();
    expect(findBrandWord('ARCANE')).not.toBeNull();
    expect(findBrandWord('Advisory · Research · Code · Automation')).not.toBeNull();
    // Single tagline words on their own are ordinary words.
    expect(findBrandWord('Automation output and code')).toBeNull();
    expect(findBrandWord('Forge')).toBeNull();
  });

  it('uses the current brand navy, not the retired #1f3a5f', () => {
    expect(BRAND_COLORS.navy).toBe('#1b365d');
  });
});
