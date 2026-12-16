import { coverKey } from '@forge/sdk';

/** Same fallbacks as the web's album grouping (frontend/src/utils/musicLibrary.ts). */
export const UNKNOWN_ARTIST = 'Unknown artist';
export const UNKNOWN_ALBUM = 'Unknown album';

/**
 * The album placeholder for a track without art (fix list 70): the album's cover key and the
 * name its initials come from. Keyed exactly as the web keys an album (coverKey of the trimmed
 * artist and album, "Unknown artist" / "Unknown album" when missing), so an album has one
 * saved shade on both apps.
 */
export function trackAlbumCover(t: {
  artist?: string | null;
  album?: string | null;
}): { key: string; name: string } {
  const album = t.album?.trim() || UNKNOWN_ALBUM;
  const artist = t.artist?.trim() || UNKNOWN_ARTIST;
  return { key: coverKey({ artist, album }), name: album };
}
