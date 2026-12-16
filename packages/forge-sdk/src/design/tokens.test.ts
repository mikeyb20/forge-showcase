import { describe, it, expect } from 'vitest';
import {
  resolveTheme, renderThemeBlock, renderLightBlock, renderThemeCss, renderAuxCss,
  darkColors, lightColors, staticTokens, renderPaletteBlocks,
  THEMES, THEME_NAMES, DEFAULT_THEME_NAME, parseThemeName,
  FONTS, FONT_NAMES, DEFAULT_FONT_NAME, parseFontName, nativeFontFamily, typographyTokens,
  type ThemeColors,
} from './tokens';

// WCAG 2.x relative luminance / contrast ratio for #rrggbb colors.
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

// Flatten a possibly translucent #rrggbbaa color onto an opaque #rrggbb background.
function over(color: string, bg: string): string {
  if (color.length !== 9) return color;
  const a = parseInt(color.slice(7, 9), 16) / 255;
  const ch = (i: number): string =>
    Math.round(parseInt(color.slice(i, i + 2), 16) * a + parseInt(bg.slice(i, i + 2), 16) * (1 - a))
      .toString(16)
      .padStart(2, '0');
  return `#${ch(1)}${ch(3)}${ch(5)}`;
}

describe('design tokens', () => {
  it('renders the exact current @theme accent/surface values', () => {
    const b = renderThemeBlock();
    expect(b).toContain('--color-accent: #e08a4a;');
    expect(b).toContain('--color-on-accent: #121a26;');
    expect(b).toContain('--color-tonal: #e08a4a;');
    expect(b).toContain('--color-on-tonal: #121a26;');
    expect(b).toContain('--color-surface-primary: #121a26;');
    expect(b).toContain('--radius-md: 0.5rem;');
    expect(b.startsWith('@theme {')).toBe(true);
    expect(b.endsWith('}')).toBe(true);
  });

  it('light block overrides colors and shadows only', () => {
    const l = renderLightBlock();
    expect(l).toContain('--color-surface-primary: #f7f4ef;');
    expect(l).toContain('--shadow-sm: 0 1px 2px 0 rgb(0 0 0 / 0.05);');
    expect(l).toContain('--color-text-inverse: #e4e9f0;');   // light inverse = dark-mode text (chunk 60a)
    expect(l).toContain('--color-accent: #1b365d;');
    expect(l).toContain('--color-tonal: #1b365d1f;');
    expect(l).toContain('--color-on-tonal: #1b365d;');
    expect(l).not.toContain('--radius-');
    expect(l).not.toContain('--color-success');
  });

  it('palette blocks cover every non-default theme in dark and light', () => {
    const p = renderPaletteBlocks();
    for (const n of THEME_NAMES.filter((x) => x !== DEFAULT_THEME_NAME)) {
      expect(p).toContain(`[data-theme='${n}'] {`);
      expect(p).toContain(`[data-theme='${n}'].light {`);
      expect(p).toContain(`--color-surface-primary: ${THEMES[n].dark.surfacePrimary};`);
    }
    expect(p).not.toContain(`[data-theme='${DEFAULT_THEME_NAME}']`);
  });

  it('the brand palette is the default and every earlier palette is kept', () => {
    // Palettes are only ever added, never removed or renamed, so users can always switch back.
    expect(DEFAULT_THEME_NAME).toBe('m-blachford');
    expect(THEME_NAMES).toEqual(['m-blachford', 'night-forge', 'graphite-amber', 'dusk-paper']);
    expect(THEMES['night-forge'].dark.accent).toBe('#5fd0a5');
  });

  it('AC-65 the default palette keeps id m-blachford and reads "Navy & Copper"', () => {
    expect(THEMES[DEFAULT_THEME_NAME].name).toBe('m-blachford');
    expect(THEMES['m-blachford'].label).toBe('Navy & Copper');
    expect(THEMES['m-blachford'].description.length).toBeGreaterThan(0);
  });

  it('renderThemeCss = theme block + light block + palette blocks', () => {
    expect(renderThemeCss()).toBe(
      `${renderThemeBlock()}\n\n${renderLightBlock()}\n\n${renderPaletteBlocks()}`,
    );
  });

  it('parseThemeName accepts known names and falls back to the default', () => {
    expect(parseThemeName('dusk-paper')).toBe('dusk-paper');
    expect(parseThemeName('nope')).toBe(DEFAULT_THEME_NAME);
    expect(parseThemeName(null)).toBe(DEFAULT_THEME_NAME);
  });

  describe.each(THEME_NAMES.flatMap((n) => (['dark', 'light'] as const).map((m) => [n, m] as const)))(
    '%s (%s) contrast',
    (name, mode) => {
      const c: ThemeColors = THEMES[name][mode];
      it('primary text is readable but not stark (11-15.5:1)', () => {
        const r = contrast(c.textPrimary, c.surfacePrimary);
        expect(r).toBeGreaterThanOrEqual(11);
        expect(r).toBeLessThanOrEqual(15.5);
      });
      it('secondary and muted text meet WCAG AA (4.5:1) on every surface', () => {
        for (const bg of [c.surfacePrimary, c.surfaceSecondary]) {
          expect(contrast(c.textSecondary, bg)).toBeGreaterThanOrEqual(4.5);
          expect(contrast(c.textMuted, bg)).toBeGreaterThanOrEqual(4.5);
        }
      });
      it('text on accent meets 4.5:1 and accent meets 3:1 on the page', () => {
        expect(contrast(c.onAccent, c.accent)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(c.onAccent, c.accentHover)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(c.accent, c.surfacePrimary)).toBeGreaterThanOrEqual(3);
      });
      it('fix item 52: text on a tonal button meets 4.5:1 on every surface, resting and hovered', () => {
        for (const bg of [c.surfacePrimary, c.surfaceSecondary, c.surfaceTertiary, c.surfaceElevated]) {
          expect(contrast(c.onTonal, over(c.tonal, bg))).toBeGreaterThanOrEqual(4.5);
          expect(contrast(c.onTonal, over(c.tonalHover, bg))).toBeGreaterThanOrEqual(4.5);
        }
      });
      if (mode === 'dark') {
        it('fix item 52: dark tonal = the filled accent button (no visible change)', () => {
          expect(c.tonal).toBe(c.accent);
          expect(c.tonalHover).toBe(c.accentHover);
          expect(c.onTonal).toBe(c.onAccent);
          expect(c.tonalBorder).toBe(c.accent);
        });
      } else {
        it('fix item 52: light tonal is a translucent accent tint, quieter than the filled button', () => {
          expect(c.tonal).toBe(`${c.accent}1f`);
          expect(c.tonalHover).toBe(`${c.accent}33`);
          expect(c.tonalBorder).toBe(`${c.accent}40`);
          expect(contrast(over(c.tonal, c.surfacePrimary), c.surfacePrimary)).toBeLessThan(1.5);
        });
      }
      it('header fade keeps text readable and the rule visible (AC-70)', () => {
        expect(contrast(c.textPrimary, c.headerFade)).toBeGreaterThanOrEqual(7);
        expect(contrast(c.headerRule, c.headerFade)).toBeGreaterThanOrEqual(3);
        expect(contrast(c.headerRule, c.surfaceSecondary)).toBeGreaterThanOrEqual(3);
      });
    },
  );

  it('resolveTheme merges static + per-mode colors', () => {
    expect(resolveTheme('dark')).toMatchObject({ ...staticTokens, ...darkColors });
    expect(resolveTheme('light')).toMatchObject({ ...staticTokens, ...lightColors });
    expect(resolveTheme('dark').surfacePrimary).toBe('#121a26');
    expect(resolveTheme('light').surfacePrimary).toBe('#f7f4ef');
    expect(resolveTheme('dark', 'night-forge').surfacePrimary).toBe('#0e1318');
  });

  it('resolveTheme picks the named palette', () => {
    expect(resolveTheme('dark', 'graphite-amber')).toMatchObject(THEMES['graphite-amber'].dark);
    expect(resolveTheme('light', 'dusk-paper')).toMatchObject(THEMES['dusk-paper'].light);
    expect(resolveTheme('dark', 'dusk-paper').fontSizeMd).toBe(16);
  });

  it('resolveTheme includes typography + motion tokens (mode-independent)', () => {
    const t = resolveTheme('dark');
    expect(t.fontSizeMd).toBe(16);
    expect(t.lineHeightMd).toBe(24);
    expect(t.fontWeightSemibold).toBe('600');
    expect(t.durationBase).toBe(200);
    expect(t.easeStandard).toContain('cubic-bezier');
    expect(resolveTheme('light').fontSizeMd).toBe(t.fontSizeMd);
  });

  it('resolveTheme exposes the numeric spacing/radius scale for RN', () => {
    const t = resolveTheme('dark');
    expect([t.spaceXs, t.spaceSm, t.spaceMd, t.spaceLg, t.spaceXl, t.space2xl]).toEqual([
      4, 8, 12, 16, 24, 32,
    ]);
    expect([t.radSm, t.radMd, t.radLg, t.radXl, t.radFull]).toEqual([4, 8, 12, 16, 9999]);
    expect(resolveTheme('light').spaceMd).toBe(t.spaceMd);
  });

  it('layout tokens do not leak into the rendered CSS', () => {
    expect(renderThemeCss()).not.toContain('space-');
    expect(renderAuxCss()).not.toContain('rad-');
  });

  it('renderAuxCss emits a :root block with rem/ms-formatted vars', () => {
    const a = renderAuxCss();
    expect(a.startsWith(':root {')).toBe(true);
    expect(a.endsWith('}')).toBe(true);
    expect(a).toContain('--font-size-md: 1rem;');     // 16/16
    expect(a).toContain('--font-size-sm: 0.875rem;'); // 14/16
    expect(a).toContain('--duration-base: 200ms;');
    expect(a).toContain('--font-weight-semibold: 600;');
    expect(a).toContain('--ease-standard: cubic-bezier(0.4, 0, 0.2, 1);');
  });

  describe('fonts (F-33)', () => {
    it('offers Inter (default), OpenDyslexic, Atkinson Hyperlegible, Lexend and the device font', () => {
      expect(FONT_NAMES).toEqual(['inter', 'opendyslexic', 'atkinson', 'lexend', 'system']);
      expect(DEFAULT_FONT_NAME).toBe('inter');
      expect(FONT_NAMES.map((n) => FONTS[n].label)).toEqual([
        'Inter', 'OpenDyslexic', 'Atkinson Hyperlegible', 'Lexend', "This device's font",
      ]);
      expect(FONTS.inter.web).toBe(typographyTokens.fontFamilySans);
    });

    it('parseFontName accepts known names and falls back to Inter', () => {
      expect(parseFontName('opendyslexic')).toBe('opendyslexic');
      expect(parseFontName('comic-sans')).toBe('inter');
      expect(parseFontName(undefined)).toBe('inter');
    });

    it('nativeFontFamily picks the bold file for 600+ and nothing for the device font', () => {
      expect(nativeFontFamily('lexend')).toBe('Lexend-Regular');
      expect(nativeFontFamily('lexend', '500')).toBe('Lexend-Regular');
      expect(nativeFontFamily('lexend', '600')).toBe('Lexend-Bold');
      expect(nativeFontFamily('opendyslexic', 'bold')).toBe('OpenDyslexic-Bold');
      expect(nativeFontFamily('atkinson', 700)).toBe('AtkinsonHyperlegible-Bold');
      expect(nativeFontFamily('system', '700')).toBeUndefined();
    });

    it('renderAuxCss emits one [data-font] rule per non-default font', () => {
      const a = renderAuxCss();
      for (const n of FONT_NAMES) {
        if (n === DEFAULT_FONT_NAME) expect(a).not.toContain(`[data-font='${n}']`);
        else expect(a).toContain(`[data-font='${n}'] {\n  --font-family-sans: ${FONTS[n].web};\n}`);
      }
      expect(a.startsWith(':root {')).toBe(true);
    });
  });
});
