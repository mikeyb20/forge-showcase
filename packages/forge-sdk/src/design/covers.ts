// packages/forge-sdk/src/design/covers.ts
// Placeholder covers (fix list 54): anything without a real image (a project, album, playlist
// or folder) shows the hat art, its initials and its type on one of 12 brand shades. The server
// saves which shade an item got (GET /api/v1/covers assigns the least-used one the first time,
// PUT repicks); this file holds the colours and the pure helpers both apps use. No platform
// globals. A real cover or album art always wins over the placeholder.

import { darkenHex } from '../core/color.ts';

export type CoverType = 'project' | 'album' | 'playlist' | 'folder';

export const COVER_TYPES: readonly CoverType[] = ['project', 'album', 'playlist', 'folder'];

export interface CoverShade {
  /** Stable id used in labels and tests, e.g. "teal-dark". */
  id: string;
  /** Plain name for the repick list ("Teal, deep"). */
  name: string;
  /** Base colour (bottom-right of the tile). White text passes 4.5:1 on it. */
  color: string;
  /** Darker start of the tile's gradient (top-left, behind the initials). */
  colorDeep: string;
}

const BASES: ReadonlyArray<readonly [string, string, string]> = [
  // Deep tones first, then the lighter ones, each walking the six hues in the same order, so
  // shades handed out in creation order (0, 1, 2 ...) never put two of a hue side by side.
  ['navy-dark', 'Navy, deep', '#1b365d'],
  ['copper-dark', 'Copper, deep', '#8a4214'],
  ['teal-dark', 'Teal, deep', '#1f5a56'],
  ['plum-dark', 'Plum, deep', '#4e2c62'],
  ['slate-dark', 'Slate, deep', '#36424f'],
  ['olive-dark', 'Olive, deep', '#4a5220'],
  ['navy-light', 'Navy, light', '#2e5584'],
  ['copper-light', 'Copper, light', '#a8561d'],
  ['teal-light', 'Teal, light', '#2c7570'],
  ['plum-light', 'Plum, light', '#6c4585'],
  ['slate-light', 'Slate, light', '#506073'],
  ['olive-light', 'Olive, light', '#5f6a2a'],
];

/** The 12 cover shades, indexed by the number the server saves (0-11). */
export const COVER_SHADES: readonly CoverShade[] = BASES.map(([id, name, color]) => ({
  id,
  name,
  color,
  colorDeep: darkenHex(color, 0.18),
}));

export const COVER_SHADE_COUNT = COVER_SHADES.length;

/** Text and hat colours on every shade (white initials pass 4.5:1 on both gradient ends). */
export const COVER_INK = '#ffffff';

/** The shade for a saved index; anything out of range (or not loaded yet) falls back to 0. */
export function coverShade(index: number | null | undefined): CoverShade {
  const i = typeof index === 'number' && Number.isInteger(index) ? index : 0;
  return COVER_SHADES[i >= 0 && i < COVER_SHADE_COUNT ? i : 0]!;
}

/**
 * Up to two initials: the first letter or digit of the first two words ("Arcane Industry" ->
 * "AI", "poker-trainer" -> "PT", "Forge" -> "F"). Words split on anything that isn't a letter
 * or digit. A name with neither gives "#".
 */
export function coverInitials(name: string): string {
  const words = name.match(/[\p{L}\p{N}]+/gu) ?? [];
  const letters = words.slice(0, 2).map((w) => Array.from(w)[0]!.toLocaleUpperCase());
  return letters.length ? letters.join('') : '#';
}

// cyrb53: a small, well-spread 53-bit string hash (public domain). Same answer on every
// platform, so web and phone agree on an album's key.
function hash53(str: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/**
 * The key the server saves a shade under. Projects, playlists and folders use their id.
 * Albums have no id (they are grouped from tracks by artist + album), so their key is a hash
 * of the two, trimmed and lower-cased: "al-" + 14 hex digits. Keys only ever use
 * [A-Za-z0-9_.:-] (the server's rule), so they are safe in a URL path.
 */
export function coverKey(item: { id: number | string }): string;
export function coverKey(item: { artist: string; album: string }): string;
export function coverKey(item: { id: number | string } | { artist: string; album: string }): string {
  if ('id' in item) return String(item.id);
  const norm = (s: string): string => s.trim().toLowerCase();
  return 'al-' + hash53(`${norm(item.artist)}\u0000${norm(item.album)}`).toString(16).padStart(14, '0');
}

/** True when `key` is one the server accepts (1-64 of [A-Za-z0-9_.:-]). */
export function isCoverKey(key: string): boolean {
  return /^[A-Za-z0-9_.:-]{1,64}$/.test(key);
}
