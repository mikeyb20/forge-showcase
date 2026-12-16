import { THEMES, type ThemeMode, type ThemeName } from '@forge/sdk';

export interface PaletteSwatch {
  key: 'surface' | 'accent' | 'accentSecondary' | 'text';
  label: string;
  color: string;
}

/**
 * Preview swatches for a palette card in Settings > Appearance, taken from the palette's
 * variant for the mode currently on screen. Pure (no React/RN).
 */
export function paletteSwatches(name: ThemeName, mode: ThemeMode): PaletteSwatch[] {
  const c = THEMES[name][mode];
  return [
    { key: 'surface', label: 'Surface', color: c.surfacePrimary },
    { key: 'accent', label: 'Accent', color: c.accent },
    { key: 'accentSecondary', label: 'Secondary accent', color: c.accentSecondary },
    { key: 'text', label: 'Text', color: c.textPrimary },
  ];
}
