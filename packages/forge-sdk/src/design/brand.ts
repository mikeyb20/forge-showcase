// packages/forge-sdk/src/design/brand.ts
// Forge's brand data: the product name, fixed brand colours and the About points. Pure data, no
// platform globals.
// Rule (Michael, 2026-12-08, D-37): Forge keeps the brand ART STYLE only (the hat, navy and
// copper). No words from the incorporation kit appear anywhere a user or a screen reader can see
// them, so they are not kept here either. BRAND_FORBIDDEN_WORDS lists them for the tests.
// Brand image files live in frontend/public/brand/ and mobile/assets/brand/. The round emblem
// files have lettering on the ring and stay in the repo unused.

export interface BrandInfo {
  /** Product name of this app. */
  product: string;
}

export const BRAND: BrandInfo = {
  product: 'Forge',
};

/** What the Forge demo shows (Settings > About on web, More > About on phone). */
export const BRAND_ABOUT_POINTS: readonly string[] = [
  'An HTTP and WebSocket server written from scratch in C++20 on raw POSIX sockets, with PostgreSQL.',
  'A React web app and an Android app that share one TypeScript SDK and one design system.',
  'Files, music with a live visualizer, photos, chat, notes, projects and a calendar, all self-hosted.',
  'Runs on a home server and is reached privately over Tailscale.',
];

/**
 * Words that must never be shown or read out (F-18, AC-63). Matched case-insensitively. The
 * tagline words are only forbidden together as the tagline, so it is listed as a phrase pattern.
 */
export const BRAND_FORBIDDEN_PATTERNS: readonly RegExp[] = [
  /blachford/i,
  /technical solutions/i,
  /\barcane\b/i,
  /advisory\W+research\W+code/i,
];

/** The first forbidden pattern found in `text`, or null when it is clean. */
export function findBrandWord(text: string): string | null {
  for (const p of BRAND_FORBIDDEN_PATTERNS) {
    const m = text.match(p);
    if (m) return m[0];
  }
  return null;
}

/** Brand colours that stay fixed whatever palette is picked (icon tile, splash). */
export const BRAND_COLORS = {
  navy: '#1b365d',
  copper: '#e08a4a',
  /** Copper for small text on light backgrounds (5.23:1 on white). */
  copperText: '#a8561d',
  paper: '#f7f4ef',
  white: '#ffffff',
} as const;
