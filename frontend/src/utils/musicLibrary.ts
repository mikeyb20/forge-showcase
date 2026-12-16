import { trackTitle, type LibraryTrackInfo } from '@forge/sdk';

export const UNKNOWN_ARTIST = 'Unknown artist';
export const UNKNOWN_ALBUM = 'Unknown album';

export interface AlbumGroup {
  key: string;
  album: string;
  artist: string;
  tracks: LibraryTrackInfo[];
  /** First track in the album that has cover art, for the album tile. */
  coverFileId: number | null;
  durationSeconds: number;
}

export interface ArtistGroup {
  key: string;
  artist: string;
  tracks: LibraryTrackInfo[];
  albumCount: number;
}

function byName(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });
}

/** Group tracks into albums (album + artist), sorted by artist then album; unknowns last. */
export function groupAlbums(tracks: readonly LibraryTrackInfo[]): AlbumGroup[] {
  const map = new Map<string, AlbumGroup>();
  for (const t of tracks) {
    const album = t.album?.trim() || UNKNOWN_ALBUM;
    const artist = t.artist?.trim() || UNKNOWN_ARTIST;
    const key = `${artist.toLowerCase()}\u0000${album.toLowerCase()}`;
    let g = map.get(key);
    if (!g) {
      g = { key, album, artist, tracks: [], coverFileId: null, durationSeconds: 0 };
      map.set(key, g);
    }
    g.tracks.push(t);
    if (g.coverFileId === null && t.cover_art_url) g.coverFileId = t.file_id;
    g.durationSeconds += t.duration_seconds ?? 0;
  }
  const isUnknown = (g: AlbumGroup) => g.album === UNKNOWN_ALBUM;
  return [...map.values()]
    .map((g) => ({ ...g, tracks: [...g.tracks].sort((a, b) => byName(trackTitle(a), trackTitle(b))) }))
    .sort((a, b) =>
      Number(isUnknown(a)) - Number(isUnknown(b)) || byName(a.artist, b.artist) || byName(a.album, b.album),
    );
}

/** Group tracks by artist, sorted by name; "Unknown artist" last. */
export function groupArtists(tracks: readonly LibraryTrackInfo[]): ArtistGroup[] {
  const map = new Map<string, { artist: string; tracks: LibraryTrackInfo[]; albums: Set<string> }>();
  for (const t of tracks) {
    const artist = t.artist?.trim() || UNKNOWN_ARTIST;
    const key = artist.toLowerCase();
    let g = map.get(key);
    if (!g) {
      g = { artist, tracks: [], albums: new Set() };
      map.set(key, g);
    }
    g.tracks.push(t);
    g.albums.add((t.album?.trim() || UNKNOWN_ALBUM).toLowerCase());
  }
  return [...map.entries()]
    .map(([key, g]) => ({ key, artist: g.artist, tracks: g.tracks, albumCount: g.albums.size }))
    .sort(
      (a, b) =>
        Number(a.artist === UNKNOWN_ARTIST) - Number(b.artist === UNKNOWN_ARTIST) ||
        byName(a.artist, b.artist),
    );
}
