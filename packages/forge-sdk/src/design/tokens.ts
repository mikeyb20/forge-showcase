// packages/forge-sdk/src/design/tokens.ts
// Typed home for Forge visual tokens. Pure data + pure string helpers — no platform
// globals (see packages/forge-sdk/README.md neutrality contract).
// Web: frontend/src/index.css's @theme/.light region must match renderThemeCss();
//   a frontend vitest gate (theme-tokens-sync.test.ts) enforces parity. Edit BOTH when
//   changing a token VALUE (rare); the test will fail loudly if they drift.
// Mobile (chunk 59): consume resolveTheme(mode, themeName).
// Themes: four named palettes (THEMES), each with a dark and a light variant. The default
//   palette renders into @theme/.light; the others render as [data-theme='<name>'] overrides.
// NOTE: typography + motion tokens are intentionally absent (deferred to chunk 59/60 —
//   they don't exist in index.css today; adding them would change web pixels).

export type ThemeMode = 'dark' | 'light';

/** Named color palettes the user can pick (Settings > Appearance on web and mobile). */
export type ThemeName = 'm-blachford' | 'night-forge' | 'graphite-amber' | 'dusk-paper';

export const DEFAULT_THEME_NAME: ThemeName = 'm-blachford';

/** Theme-dependent colors (differ per palette and between dark and light). */
export interface ThemeColors {
  accent: string;
  accentHover: string;
  accentMuted: string;
  /** Second brand color: links on accent surfaces, visualizer gradients, highlights. */
  accentSecondary: string;
  /** Text/icon color on an `accent` fill (buttons, badges). Meets 4.5:1 on accent. */
  onAccent: string;
  /** Tonal button fill (fix item 52): the quieter style for every button that isn't the screen's
   *  one main action. Light modes: a light accent tint (translucent, so it sits on any surface).
   *  Dark modes: the same as `accent`, so dark screens look as before. */
  tonal: string;
  /** Tonal fill on hover/press: a stronger tint in light modes, `accentHover` in dark modes. */
  tonalHover: string;
  /** Text/icon color on a `tonal` fill. >= 4.5:1 on tonal and tonalHover over every surface. */
  onTonal: string;
  /** 1 px edge of a tonal button: a 25% accent line in light modes (as in the approved mock),
   *  the fill color in dark modes (invisible). */
  tonalBorder: string;
  surfacePrimary: string;
  surfaceSecondary: string;
  surfaceTertiary: string;
  surfaceElevated: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  textInverse: string;
  borderDefault: string;
  borderSubtle: string;
  borderFocus: string;
  /** Header flavour (AC-70): the header fades in from this tint of the secondary accent on the
   *  left to surfaceSecondary. textPrimary on it >= 7:1. */
  headerFade: string;
  /** The 2 px line under the header and the "/" before the page name. >= 3:1 on headerFade and
   *  surfaceSecondary. */
  headerRule: string;
  shadowSm: string;
  shadowMd: string;
  shadowLg: string;
  shadowOverlay: string;
}

/** Theme-independent tokens (identical across modes). */
export interface StaticTokens {
  success: string;
  warning: string;
  error: string;
  info: string;
  radiusSm: string;
  radiusMd: string;
  radiusLg: string;
  radiusXl: string;
  radiusFull: string;
  spacingSidebarExpanded: string;
  spacingSidebarCollapsed: string;
  spacingNavbarHeight: string;
  spacingPlayerHeight: string;
}

/** Typography tokens (mode-independent). Sizes/line-heights are NUMBERS (px) so React Native
 *  consumes them directly; the web renderer formats them to rem. Weights + family are strings
 *  (valid in both RN `fontWeight` and CSS). */
export interface TypographyTokens {
  fontFamilySans: string;
  fontSizeXs: number;
  fontSizeSm: number;
  fontSizeMd: number;
  fontSizeLg: number;
  fontSizeXl: number;
  fontSize2xl: number;
  fontSize3xl: number;
  lineHeightXs: number;
  lineHeightSm: number;
  lineHeightMd: number;
  lineHeightLg: number;
  lineHeightXl: number;
  lineHeight2xl: number;
  lineHeight3xl: number;
  fontWeightNormal: string;
  fontWeightMedium: string;
  fontWeightSemibold: string;
  fontWeightBold: string;
}

/** Layout tokens (mode-independent). NUMBERS (dp) for React Native — the radius/spacing
 *  StaticTokens above are CSS strings for the web renderer and stay untouched. Mobile snaps
 *  its ad-hoc paddings/margins/radii to this scale (chunk: spacing-radius tokens).
 *  Scale: space 4/8/12/16/24/32; radii 4/8/12/16 + full. */
export interface LayoutTokens {
  spaceXs: number;
  spaceSm: number;
  spaceMd: number;
  spaceLg: number;
  spaceXl: number;
  space2xl: number;
  radSm: number;
  radMd: number;
  radLg: number;
  radXl: number;
  radFull: number;
}

/** Motion tokens (mode-independent). Durations are NUMBERS (ms) so RN Animated consumes them
 *  directly; the web renderer appends `ms`. Easings are CSS cubic-bezier strings (web-oriented;
 *  RN ignores them). VALUES ARE SEEDED (no motion spec in the design guide) — retune freely. */
export interface MotionTokens {
  durationFast: number;
  durationBase: number;
  durationSlow: number;
  easeStandard: string;
  easeIn: string;
  easeOut: string;
}

/** Fully resolved token set for one mode (colors + static + typography + motion + layout). */
export type ResolvedTheme = ThemeColors &
  StaticTokens &
  TypographyTokens &
  MotionTokens &
  LayoutTokens;

// --- Static values (identical in every palette) ---

export const staticTokens: StaticTokens = {
  success: '#22c55e',
  warning: '#f59e0b',
  error: '#ef4444',
  info: '#3b82f6',
  radiusSm: '0.25rem',
  radiusMd: '0.5rem',
  radiusLg: '0.75rem',
  radiusXl: '1rem',
  radiusFull: '9999px',
  spacingSidebarExpanded: '16rem',
  spacingSidebarCollapsed: '4rem',
  spacingNavbarHeight: '3.5rem',
  spacingPlayerHeight: '4.5rem',
};

// Typography — sizes seeded from the design guide's type scale
// (docs/ui_design_guide.md §Typography = Tailwind defaults in px: 12/14/16/18/20/24/30).
// Line-heights are the matching Tailwind defaults.
export const typographyTokens: TypographyTokens = {
  fontFamilySans: "'Inter Variable', Inter, system-ui, sans-serif",
  fontSizeXs: 12,
  fontSizeSm: 14,
  fontSizeMd: 16,
  fontSizeLg: 18,
  fontSizeXl: 20,
  fontSize2xl: 24,
  fontSize3xl: 30,
  lineHeightXs: 16,
  lineHeightSm: 20,
  lineHeightMd: 24,
  lineHeightLg: 28,
  lineHeightXl: 28,
  lineHeight2xl: 32,
  lineHeight3xl: 36,
  fontWeightNormal: '400',
  fontWeightMedium: '500',
  fontWeightSemibold: '600',
  fontWeightBold: '700',
};

// Fonts (F-33, D-40) — the user picks one per device, like the palette. Every font is
// self-hosted: web serves the @fontsource files, the phone bundles TTF/OTF copies made from
// them (scripts/fonts/make-mobile-fonts.py). `web` is the CSS family stack that replaces
// --font-family-sans; `native` names the phone's loaded families per weight (null = the
// device's own font, so nothing is loaded or set).
export type FontName = 'inter' | 'opendyslexic' | 'atkinson' | 'lexend' | 'system';

export interface FontDefinition {
  name: FontName;
  label: string;
  web: string;
  native: { regular: string; bold: string } | null;
}

const SYSTEM_STACK = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";

export const FONTS: Record<FontName, FontDefinition> = {
  inter: {
    name: 'inter',
    label: 'Inter',
    web: typographyTokens.fontFamilySans,
    native: { regular: 'Inter-Regular', bold: 'Inter-Bold' },
  },
  opendyslexic: {
    name: 'opendyslexic',
    label: 'OpenDyslexic',
    web: `OpenDyslexic, ${SYSTEM_STACK}`,
    native: { regular: 'OpenDyslexic-Regular', bold: 'OpenDyslexic-Bold' },
  },
  atkinson: {
    name: 'atkinson',
    label: 'Atkinson Hyperlegible',
    web: `'Atkinson Hyperlegible', ${SYSTEM_STACK}`,
    native: { regular: 'AtkinsonHyperlegible-Regular', bold: 'AtkinsonHyperlegible-Bold' },
  },
  lexend: {
    name: 'lexend',
    label: 'Lexend',
    web: `'Lexend Variable', Lexend, ${SYSTEM_STACK}`,
    native: { regular: 'Lexend-Regular', bold: 'Lexend-Bold' },
  },
  system: {
    name: 'system',
    label: "This device's font",
    web: SYSTEM_STACK,
    native: null,
  },
};

export const FONT_NAMES: readonly FontName[] = ['inter', 'opendyslexic', 'atkinson', 'lexend', 'system'];

export const DEFAULT_FONT_NAME: FontName = 'inter';

/** A stored font choice, or the default for anything unknown. */
export function parseFontName(raw: unknown): FontName {
  return typeof raw === 'string' && (FONT_NAMES as readonly string[]).includes(raw)
    ? (raw as FontName)
    : DEFAULT_FONT_NAME;
}

/** The phone font family for a weight: bold faces (600+) use the bold file. */
export function nativeFontFamily(font: FontName, weight?: string | number): string | undefined {
  const n = FONTS[font].native;
  if (!n) return undefined;
  const w = typeof weight === 'number' ? weight : weight === 'bold' ? 700 : Number(weight ?? 400);
  return w >= 600 ? n.bold : n.regular;
}

// Motion — INVENTED defaults (no motion spec in the design guide); single source of truth here.
export const motionTokens: MotionTokens = {
  durationFast: 150,
  durationBase: 200,
  durationSlow: 300,
  easeStandard: 'cubic-bezier(0.4, 0, 0.2, 1)',
  easeIn: 'cubic-bezier(0.4, 0, 1, 1)',
  easeOut: 'cubic-bezier(0, 0, 0.2, 1)',
};

export const layoutTokens: LayoutTokens = {
  spaceXs: 4,
  spaceSm: 8,
  spaceMd: 12,
  spaceLg: 16,
  spaceXl: 24,
  space2xl: 32,
  radSm: 4,
  radMd: 8,
  radLg: 12,
  radXl: 16,
  radFull: 9999,
};

const DARK_SHADOWS = {
  shadowSm: '0 1px 2px 0 rgb(0 0 0 / 0.3)',
  shadowMd: '0 4px 6px -1px rgb(0 0 0 / 0.4)',
  shadowLg: '0 10px 15px -3px rgb(0 0 0 / 0.5)',
  shadowOverlay: '0 25px 50px -12px rgb(0 0 0 / 0.6)',
};

const LIGHT_SHADOWS = {
  shadowSm: '0 1px 2px 0 rgb(0 0 0 / 0.05)',
  shadowMd: '0 4px 6px -1px rgb(0 0 0 / 0.1)',
  shadowLg: '0 10px 15px -3px rgb(0 0 0 / 0.1)',
  shadowOverlay: '0 25px 50px -12px rgb(0 0 0 / 0.25)',
};

export interface ThemeDefinition {
  name: ThemeName;
  label: string;
  description: string;
  dark: ThemeColors;
  light: ThemeColors;
}

// Contrast targets (checked in tokens.test.ts): textPrimary 11-15:1 (easy on the eyes, not
// stark white-on-black), textSecondary and textMuted >= 4.5:1 on surfacePrimary, onAccent >= 4.5:1
// on accent, accent >= 3:1 on surfacePrimary (WCAG non-text contrast), onTonal >= 4.5:1 on tonal
// and tonalHover over every surface (fix item 52).
export const THEMES: Record<ThemeName, ThemeDefinition> = {
  // Brand palette from the brand kit (BRAND.md, 2026-12-07): navy #1b365d, copper
  // #c26a2b/#a8561d (light) and #e08a4a (dark). Light = the business card (off-white paper, navy
  // buttons); dark = the company site's dark mode (copper buttons). Dark text is #e4e9f0, not
  // white: white on #121a26 is 17.5:1, over the 15.5:1 cap below.
  // Rule: palettes are only ever ADDED. Never replace or delete one; users can always go back.
  'm-blachford': {
    name: 'm-blachford',
    label: 'Navy & Copper',
    description: 'Deep navy and warm copper. The default.',
    dark: {
      accent: '#e08a4a',
      accentHover: '#e99d64',
      accentMuted: '#e08a4a22',
      accentSecondary: '#8fb0d9',
      onAccent: '#121a26',
      tonal: '#e08a4a',
      tonalHover: '#e99d64',
      onTonal: '#121a26',
      tonalBorder: '#e08a4a',
      surfacePrimary: '#121a26',
      surfaceSecondary: '#172131',
      surfaceTertiary: '#1e2633',
      surfaceElevated: '#263142',
      textPrimary: '#e4e9f0',
      textSecondary: '#a9b6c8',
      textMuted: '#8e9bad',
      textInverse: '#121a26',
      borderDefault: '#3f4957',
      borderSubtle: '#232d3b',
      borderFocus: '#e08a4a',
      headerFade: '#1b365d',
      headerRule: '#e08a4a',
      ...DARK_SHADOWS,
    },
    light: {
      accent: '#1b365d',
      accentHover: '#14294a',
      accentMuted: '#1b365d1f',
      accentSecondary: '#a8561d',
      onAccent: '#ffffff',
      tonal: '#1b365d1f',
      tonalHover: '#1b365d33',
      onTonal: '#1b365d',
      tonalBorder: '#1b365d40',
      surfacePrimary: '#f7f4ef',
      surfaceSecondary: '#efebe4',
      surfaceTertiary: '#e6e1d8',
      surfaceElevated: '#ffffff',
      textPrimary: '#16202e',
      textSecondary: '#4d5b6e',
      textMuted: '#5b6b80',
      textInverse: '#e4e9f0',
      borderDefault: '#ced3d9',
      borderSubtle: '#e8e3da',
      borderFocus: '#c26a2b',
      headerFade: '#dde4ee',
      headerRule: '#a8561d',
      ...LIGHT_SHADOWS,
    },
  },
  'night-forge': {
    name: 'night-forge',
    label: 'Night Forge',
    description: 'Blue-slate with soft mint and sky blue. Matches the showcase site.',
    dark: {
      accent: '#5fd0a5',
      accentHover: '#7ddcb7',
      accentMuted: '#5fd0a522',
      accentSecondary: '#7eb0ee',
      onAccent: '#08130f',
      tonal: '#5fd0a5',
      tonalHover: '#7ddcb7',
      onTonal: '#08130f',
      tonalBorder: '#5fd0a5',
      surfacePrimary: '#0e1318',
      surfaceSecondary: '#131a21',
      surfaceTertiary: '#19222b',
      surfaceElevated: '#212c37',
      textPrimary: '#dce5ec',
      textSecondary: '#97a6b3',
      textMuted: '#75858f',
      textInverse: '#0e1318',
      borderDefault: '#2a3744',
      borderSubtle: '#1c2630',
      borderFocus: '#5fd0a5',
      headerFade: '#1a2b40',
      headerRule: '#5fd0a5',
      ...DARK_SHADOWS,
    },
    light: {
      accent: '#0f7a59',
      accentHover: '#0b6449',
      accentMuted: '#0f7a591f',
      accentSecondary: '#2f6db5',
      onAccent: '#ffffff',
      tonal: '#0f7a591f',
      tonalHover: '#0f7a5933',
      onTonal: '#0b6449',
      tonalBorder: '#0f7a5940',
      surfacePrimary: '#f5f7f9',
      surfaceSecondary: '#edf1f4',
      surfaceTertiary: '#e3e9ee',
      surfaceElevated: '#ffffff',
      textPrimary: '#14202a',
      textSecondary: '#4f5f6d',
      textMuted: '#5c6b78',
      textInverse: '#dce5ec',
      borderDefault: '#d3dbe2',
      borderSubtle: '#e4e9ee',
      borderFocus: '#0f7a59',
      headerFade: '#dce8f6',
      headerRule: '#0f7a59',
      ...LIGHT_SHADOWS,
    },
  },
  'graphite-amber': {
    name: 'graphite-amber',
    label: 'Graphite & Amber',
    description: 'Warm graphite with soft amber and teal. Least blue light.',
    dark: {
      accent: '#e2a65c',
      accentHover: '#ebb877',
      accentMuted: '#e2a65c22',
      accentSecondary: '#7fb8b0',
      onAccent: '#1a1510',
      tonal: '#e2a65c',
      tonalHover: '#ebb877',
      onTonal: '#1a1510',
      tonalBorder: '#e2a65c',
      surfacePrimary: '#15171b',
      surfaceSecondary: '#1b1e23',
      surfaceTertiary: '#22262d',
      surfaceElevated: '#2b3038',
      textPrimary: '#e6e2da',
      textSecondary: '#a7a196',
      textMuted: '#8f887d',
      textInverse: '#15171b',
      borderDefault: '#353a43',
      borderSubtle: '#24282f',
      borderFocus: '#e2a65c',
      headerFade: '#1e3330',
      headerRule: '#e2a65c',
      ...DARK_SHADOWS,
    },
    light: {
      accent: '#94570c',
      accentHover: '#7a480a',
      accentMuted: '#94570c1f',
      accentSecondary: '#2c7169',
      onAccent: '#ffffff',
      tonal: '#94570c1f',
      tonalHover: '#94570c33',
      onTonal: '#7a480a',
      tonalBorder: '#94570c40',
      surfacePrimary: '#f7f4ef',
      surfaceSecondary: '#f0ebe3',
      surfaceTertiary: '#e7e0d5',
      surfaceElevated: '#fffdf9',
      textPrimary: '#24211c',
      textSecondary: '#5e574d',
      textMuted: '#6e665a',
      textInverse: '#e6e2da',
      borderDefault: '#ddd5c8',
      borderSubtle: '#ebe5da',
      borderFocus: '#94570c',
      headerFade: '#d9ebe8',
      headerRule: '#94570c',
      ...LIGHT_SHADOWS,
    },
  },
  'dusk-paper': {
    name: 'dusk-paper',
    label: 'Dusk Paper',
    description: 'Warm paper with ink blue and clay. Best for daylight reading.',
    dark: {
      accent: '#8fc3e4',
      accentHover: '#a9d2ec',
      accentMuted: '#8fc3e422',
      accentSecondary: '#e0a07c',
      onAccent: '#14202a',
      tonal: '#8fc3e4',
      tonalHover: '#a9d2ec',
      onTonal: '#14202a',
      tonalBorder: '#8fc3e4',
      surfacePrimary: '#1d2127',
      surfaceSecondary: '#232830',
      surfaceTertiary: '#2b313a',
      surfaceElevated: '#343b46',
      textPrimary: '#ece8df',
      textSecondary: '#b0aa9f',
      textMuted: '#959086',
      textInverse: '#1d2127',
      borderDefault: '#3a414c',
      borderSubtle: '#2a3038',
      borderFocus: '#8fc3e4',
      headerFade: '#3d2e27',
      headerRule: '#8fc3e4',
      ...DARK_SHADOWS,
    },
    light: {
      accent: '#3e6c8c',
      accentHover: '#335a75',
      accentMuted: '#3e6c8c1f',
      accentSecondary: '#a1603e',
      onAccent: '#ffffff',
      tonal: '#3e6c8c1f',
      tonalHover: '#3e6c8c33',
      onTonal: '#335a75',
      tonalBorder: '#3e6c8c40',
      surfacePrimary: '#f3f0e9',
      surfaceSecondary: '#f9f7f2',
      surfaceTertiary: '#e9e4d9',
      surfaceElevated: '#fffdf8',
      textPrimary: '#2b2823',
      textSecondary: '#5f594f',
      textMuted: '#6d675c',
      textInverse: '#ece8df',
      borderDefault: '#ddd7ca',
      borderSubtle: '#ebe6dc',
      borderFocus: '#3e6c8c',
      headerFade: '#f2e1d6',
      headerRule: '#3e6c8c',
      ...LIGHT_SHADOWS,
    },
  },
};

export const THEME_NAMES: readonly ThemeName[] = [
  'm-blachford',
  'night-forge',
  'graphite-amber',
  'dusk-paper',
];

/** Narrow an unknown stored value to a ThemeName, falling back to the default palette. */
export function parseThemeName(raw: unknown): ThemeName {
  return typeof raw === 'string' && (THEME_NAMES as readonly string[]).includes(raw)
    ? (raw as ThemeName)
    : DEFAULT_THEME_NAME;
}

/** Default palette's dark/light colors (kept as named exports for existing consumers). */
export const darkColors: ThemeColors = THEMES[DEFAULT_THEME_NAME].dark;
export const lightColors: ThemeColors = THEMES[DEFAULT_THEME_NAME].light;

export function resolveTheme(
  mode: ThemeMode,
  name: ThemeName = DEFAULT_THEME_NAME,
): ResolvedTheme {
  const palette = THEMES[name] ?? THEMES[DEFAULT_THEME_NAME];
  return {
    ...staticTokens,
    ...typographyTokens,
    ...motionTokens,
    ...layoutTokens,
    ...(mode === 'light' ? palette.light : palette.dark),
  };
}

// --- CSS rendering ---------------------------------------------------------------------
// The default palette's dark colors (plus the static tokens) render into Tailwind's @theme
// block, which is what generates the utilities (bg-accent, text-on-accent, ...). Its light
// colors render into `.light`. Every other palette renders as `[data-theme='<name>']` (dark)
// and `[data-theme='<name>'].light` (light) overrides of the same variables; the web
// ThemeProvider sets `data-theme` and the `light` class on <html>. Output must match
// index.css's marked region byte-for-byte (theme-tokens-sync.test.ts enforces it).

const NL = '\n';

interface CssGroup {
  /** Group-header comment; omitted in override blocks, which have no headers. */
  comment?: string;
  vars: Array<readonly [name: string, value: string]>;
}

function colorGroups(c: ThemeColors, withComments: boolean): CssGroup[] {
  const groups: CssGroup[] = [
    {
      comment: 'Accent',
      vars: [
        ['--color-accent', c.accent],
        ['--color-accent-hover', c.accentHover],
        ['--color-accent-muted', c.accentMuted],
        ['--color-accent-secondary', c.accentSecondary],
        ['--color-on-accent', c.onAccent],
      ],
    },
    {
      comment: 'Tonal buttons (fix item 52)',
      vars: [
        ['--color-tonal', c.tonal],
        ['--color-tonal-hover', c.tonalHover],
        ['--color-on-tonal', c.onTonal],
        ['--color-tonal-border', c.tonalBorder],
      ],
    },
    {
      comment: 'Surfaces',
      vars: [
        ['--color-surface-primary', c.surfacePrimary],
        ['--color-surface-secondary', c.surfaceSecondary],
        ['--color-surface-tertiary', c.surfaceTertiary],
        ['--color-surface-elevated', c.surfaceElevated],
      ],
    },
    {
      comment: 'Text',
      vars: [
        ['--color-text-primary', c.textPrimary],
        ['--color-text-secondary', c.textSecondary],
        ['--color-text-muted', c.textMuted],
        ['--color-text-inverse', c.textInverse],
      ],
    },
    {
      comment: 'Borders',
      vars: [
        ['--color-border-default', c.borderDefault],
        ['--color-border-subtle', c.borderSubtle],
        ['--color-border-focus', c.borderFocus],
      ],
    },
    {
      comment: 'Header',
      vars: [
        ['--color-header-fade', c.headerFade],
        ['--color-header-rule', c.headerRule],
      ],
    },
  ];
  const shadows: CssGroup = {
    comment: 'Shadows',
    vars: [
      ['--shadow-sm', c.shadowSm],
      ['--shadow-md', c.shadowMd],
      ['--shadow-lg', c.shadowLg],
      ['--shadow-overlay', c.shadowOverlay],
    ],
  };
  const all = [...groups, shadows];
  return withComments ? all : all.map((g) => ({ vars: g.vars }));
}

const STATIC_GROUPS: readonly CssGroup[] = [
  {
    comment: 'Semantic',
    vars: [
      ['--color-success', staticTokens.success],
      ['--color-warning', staticTokens.warning],
      ['--color-error', staticTokens.error],
      ['--color-info', staticTokens.info],
    ],
  },
  {
    comment: 'Radii',
    vars: [
      ['--radius-sm', staticTokens.radiusSm],
      ['--radius-md', staticTokens.radiusMd],
      ['--radius-lg', staticTokens.radiusLg],
      ['--radius-xl', staticTokens.radiusXl],
      ['--radius-full', staticTokens.radiusFull],
    ],
  },
  {
    comment: 'Spacing scale (extends Tailwind defaults)',
    vars: [
      ['--spacing-sidebar-expanded', staticTokens.spacingSidebarExpanded],
      ['--spacing-sidebar-collapsed', staticTokens.spacingSidebarCollapsed],
      ['--spacing-navbar-height', staticTokens.spacingNavbarHeight],
      ['--spacing-player-height', staticTokens.spacingPlayerHeight],
    ],
  },
];

function renderBlock(selector: string, groups: readonly CssGroup[]): string {
  const lines: string[] = [`${selector} {`];
  groups.forEach((group, index) => {
    if (index > 0) lines.push('');
    if (group.comment) lines.push(`  /* ${group.comment} */`);
    for (const [name, value] of group.vars) {
      lines.push(`  ${name}: ${value};`);
    }
  });
  lines.push('}');
  return lines.join(NL);
}

/** Tailwind @theme block: default palette (dark) + static tokens. */
export function renderThemeBlock(): string {
  return renderBlock('@theme', [...colorGroups(darkColors, true), ...STATIC_GROUPS]);
}

/** `.light` overrides for the default palette. */
export function renderLightBlock(): string {
  return renderBlock('.light', colorGroups(lightColors, false));
}

/** `[data-theme]` overrides for every non-default palette, dark then light. */
export function renderPaletteBlocks(): string {
  return THEME_NAMES.filter((n) => n !== DEFAULT_THEME_NAME)
    .flatMap((n) => [
      renderBlock(`[data-theme='${n}']`, colorGroups(THEMES[n].dark, false)),
      renderBlock(`[data-theme='${n}'].light`, colorGroups(THEMES[n].light, false)),
    ])
    .join(NL + NL);
}

/** The token region (what index.css holds between the markers), no trailing newline. */
export function renderThemeCss(): string {
  return [renderThemeBlock(), renderLightBlock(), renderPaletteBlocks()].join(NL + NL);
}

// --- Aux CSS (typography + motion) -----------------------------------------------------
// Typography/motion render into a SEPARATE :root block (NOT @theme), so Tailwind generates no
// utilities and existing web pixels are unchanged — these vars are the canonical mirror of the
// SDK type/motion tokens (consumed directly by mobile; available to web). index.css holds this
// between THEME:AUX:GENERATED markers; theme-tokens-sync.test.ts enforces parity.

function pxToRem(px: number): string {
  return `${px / 16}rem`;
}

/** The aux token region (typography + motion) as a `:root { … }` block, no trailing newline. */
export function renderAuxCss(): string {
  const t = typographyTokens;
  const m = motionTokens;
  const lines: string[] = [':root {'];
  lines.push('  /* Typography */');
  lines.push(`  --font-family-sans: ${t.fontFamilySans};`);
  lines.push(`  --font-size-xs: ${pxToRem(t.fontSizeXs)};`);
  lines.push(`  --font-size-sm: ${pxToRem(t.fontSizeSm)};`);
  lines.push(`  --font-size-md: ${pxToRem(t.fontSizeMd)};`);
  lines.push(`  --font-size-lg: ${pxToRem(t.fontSizeLg)};`);
  lines.push(`  --font-size-xl: ${pxToRem(t.fontSizeXl)};`);
  lines.push(`  --font-size-2xl: ${pxToRem(t.fontSize2xl)};`);
  lines.push(`  --font-size-3xl: ${pxToRem(t.fontSize3xl)};`);
  lines.push(`  --line-height-xs: ${pxToRem(t.lineHeightXs)};`);
  lines.push(`  --line-height-sm: ${pxToRem(t.lineHeightSm)};`);
  lines.push(`  --line-height-md: ${pxToRem(t.lineHeightMd)};`);
  lines.push(`  --line-height-lg: ${pxToRem(t.lineHeightLg)};`);
  lines.push(`  --line-height-xl: ${pxToRem(t.lineHeightXl)};`);
  lines.push(`  --line-height-2xl: ${pxToRem(t.lineHeight2xl)};`);
  lines.push(`  --line-height-3xl: ${pxToRem(t.lineHeight3xl)};`);
  lines.push(`  --font-weight-normal: ${t.fontWeightNormal};`);
  lines.push(`  --font-weight-medium: ${t.fontWeightMedium};`);
  lines.push(`  --font-weight-semibold: ${t.fontWeightSemibold};`);
  lines.push(`  --font-weight-bold: ${t.fontWeightBold};`);
  lines.push('');
  lines.push('  /* Motion */');
  lines.push(`  --duration-fast: ${m.durationFast}ms;`);
  lines.push(`  --duration-base: ${m.durationBase}ms;`);
  lines.push(`  --duration-slow: ${m.durationSlow}ms;`);
  lines.push(`  --ease-standard: ${m.easeStandard};`);
  lines.push(`  --ease-in: ${m.easeIn};`);
  lines.push(`  --ease-out: ${m.easeOut};`);
  lines.push('}');
  // Font choice (F-33): <html data-font="..."> swaps the family. The default needs no rule.
  for (const name of FONT_NAMES) {
    if (name === DEFAULT_FONT_NAME) continue;
    lines.push('');
    lines.push(`[data-font='${name}'] {`);
    lines.push(`  --font-family-sans: ${FONTS[name].web};`);
    lines.push('}');
  }
  return lines.join(NL);
}
