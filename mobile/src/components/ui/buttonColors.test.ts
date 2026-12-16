import { describe, expect, it } from 'vitest';
import { resolveTheme, THEME_NAMES } from '@forge/sdk';
import { buttonColors, pressedBackground } from './buttonColors.ts';

// Fix list 70 (phone parity with fix 52): the tonal button on the phone.
describe('fix 70: buttonColors tonal variant', () => {
  for (const name of THEME_NAMES) {
    it(`${name} light: tinted fill, accent-family label, visible edge`, () => {
      const t = resolveTheme('light', name);
      const c = buttonColors('tonal', t);
      expect(c.backgroundColor).toBe(t.tonal);
      expect(c.labelColor).toBe(t.onTonal);
      expect(c.borderColor).toBe(t.tonalBorder);
      // Duller than the filled primary in light modes.
      expect(c.backgroundColor).not.toBe(buttonColors('primary', t).backgroundColor);
      expect(pressedBackground('tonal', t)).toBe(t.tonalHover);
    });

    it(`${name} dark: looks like today's primary (no visible change)`, () => {
      const t = resolveTheme('dark', name);
      const tonal = buttonColors('tonal', t);
      const primary = buttonColors('primary', t);
      expect(tonal.backgroundColor).toBe(primary.backgroundColor);
      expect(tonal.labelColor).toBe(primary.labelColor);
    });
  }

  it('fix 70: other variants are unchanged and have no visible edge', () => {
    const t = resolveTheme('light', 'm-blachford');
    expect(buttonColors('primary', t)).toEqual({ backgroundColor: t.accent, labelColor: t.onAccent, borderColor: 'transparent' });
    expect(buttonColors('secondary', t)).toEqual({ backgroundColor: t.surfaceTertiary, labelColor: t.textPrimary, borderColor: 'transparent' });
    expect(buttonColors('danger', t)).toEqual({ backgroundColor: t.error, labelColor: '#fff', borderColor: 'transparent' });
    expect(buttonColors('ghost', t).backgroundColor).toBe('transparent');
    expect(pressedBackground('primary', t)).toBeNull();
  });
});
