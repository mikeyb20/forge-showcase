/**
 * Sizes for the phone CoverTile (fix list 70), all from the tile's width so one component
 * serves 40 px row icons and large header tiles, matching the web tile's container-unit sizes
 * (frontend/src/components/ui/CoverTile.tsx). Pure, so it is unit-tested.
 */
export interface CoverTileLayout {
  initialsSize: number;
  /** Initials offset from top-left; null = centred (no type word). */
  initialsInset: number | null;
  typeSize: number;
  typeInset: number;
  hat: { width: number; height: number; right: number; bottom: number };
  radius: number;
  /** Round ◐ repick button (header-size tiles only). */
  repick: { size: number; inset: number } | null;
}

/** Tiles smaller than this show no type word and no repick button. */
export const COVER_TILE_DETAIL_MIN = 96;

export function coverTileLayout(size: number, showType: boolean): CoverTileLayout {
  const typeShown = showType && size >= COVER_TILE_DETAIL_MIN;
  const hatW = size * 0.62;
  return {
    initialsSize: Math.round(size * (typeShown ? 0.26 : 0.38)),
    initialsInset: typeShown ? Math.round(size * 0.09) : null,
    typeSize: Math.max(9, Math.round(size * 0.065)),
    typeInset: Math.round(size * 0.09),
    // The hat PNG is square-ish; the web tile uses width 62%, right -6%, bottom -10%.
    hat: { width: hatW, height: hatW, right: -size * 0.06, bottom: -size * 0.1 },
    radius: size < 64 ? 8 : 12,
    repick: size >= COVER_TILE_DETAIL_MIN ? { size: 32, inset: 6 } : null,
  };
}
