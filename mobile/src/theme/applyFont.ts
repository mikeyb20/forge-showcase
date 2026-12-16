import { FONTS, nativeFontFamily, type FontName } from '@forge/sdk';

const TEXT_KEYS = ['fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'textAlign', 'color'] as const;

type StyleRecord = Record<string, Record<string, unknown>>;

/**
 * Give every text style in a makeStyles sheet the picked font (F-33). A style counts as text
 * when it sets a text key and no fontFamily of its own (monospace stays monospace). Bold weights
 * (600+) use the bold file and drop fontWeight, because Android would otherwise bold the bold
 * face a second time. The device font changes nothing.
 */
export function applyFont<T>(styles: T, font: FontName): T {
  if (font === 'system') return styles;
  const out: StyleRecord = {};
  for (const [key, style] of Object.entries(styles as StyleRecord)) {
    if (
      style && typeof style === 'object' && !('fontFamily' in style) &&
      TEXT_KEYS.some((k) => k in style)
    ) {
      const family = nativeFontFamily(font, style.fontWeight as string | number | undefined);
      const next: Record<string, unknown> = { ...style, fontFamily: family };
      if (family === FONTS[font].native?.bold) delete next.fontWeight;
      out[key] = next;
    } else {
      out[key] = style;
    }
  }
  return out as T;
}
