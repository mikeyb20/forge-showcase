import type { ResolvedTheme } from '@forge/sdk';

export type ButtonVariant = 'primary' | 'secondary' | 'tonal' | 'danger' | 'ghost';

export interface ButtonColors {
  backgroundColor: string;
  labelColor: string;
  /** 1 px edge. Every variant has one (transparent unless tonal) so all buttons are the same size. */
  borderColor: string;
}

/**
 * Fill, label and edge for each Button variant. Pure, so it is unit-tested without a renderer.
 * `tonal` (fix list 52/70): the quiet button for everything that isn't a screen's one main
 * action. Light themes get an accent tint with accent text and a faint accent edge; dark themes'
 * tonal tokens equal the primary fill, so dark screens look as before.
 */
export function buttonColors(variant: ButtonVariant, t: ResolvedTheme): ButtonColors {
  switch (variant) {
    case 'primary':
      return { backgroundColor: t.accent, labelColor: t.onAccent, borderColor: 'transparent' };
    case 'tonal':
      return { backgroundColor: t.tonal, labelColor: t.onTonal, borderColor: t.tonalBorder };
    case 'secondary':
      return { backgroundColor: t.surfaceTertiary, labelColor: t.textPrimary, borderColor: 'transparent' };
    case 'danger':
      // The error fill is a palette-independent static red, so its label stays a fixed white.
      return { backgroundColor: t.error, labelColor: '#fff', borderColor: 'transparent' };
    case 'ghost':
      return { backgroundColor: 'transparent', labelColor: t.textPrimary, borderColor: 'transparent' };
  }
}

/** Pressed fill: tonal deepens to its hover tint; the rest keep the old opacity dip. */
export function pressedBackground(variant: ButtonVariant, t: ResolvedTheme): string | null {
  return variant === 'tonal' ? t.tonalHover : null;
}
