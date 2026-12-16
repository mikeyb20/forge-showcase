// Paths of the brand art in frontend/public/brand/ (copied from the brand kit). Forge shows the
// art only, never the kit's words (D-37): the hat is the mark everywhere.
export const BRAND_ASSETS = {
  /** White hat on a navy rounded tile, no letters (favicon, app icon). Same in every theme. */
  hatTile: '/brand/hat-tile.svg',
  /** Hat only: navy hat for light backgrounds, white hat for dark ones, white hat on navy. */
  hatLight: '/brand/hat-light.svg',
  hatDark: '/brand/hat-dark.svg',
  hatOnNavy: '/brand/hat-on-navy.svg',
} as const;
// Kept in the repo, unused (their art has lettering): favicon.svg / favicon-32.png /
// apple-touch-icon.png / icon-*.png ("MB" tile) and emblem-*.png (ring text).
