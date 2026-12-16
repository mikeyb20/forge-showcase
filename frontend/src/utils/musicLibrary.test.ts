import { describe, expect, it } from 'vitest';
import type { LibraryTrackInfo } from '@forge/sdk';
import {
  UNKNOWN_ALBUM,
  UNKNOWN_ARTIST,
  groupAlbums,
  groupArtists,
} from './musicLibrary.ts';

function t(id: number, over: Partial<LibraryTrackInfo> = {}): LibraryTrackInfo {
  return {
    file_id: id,
    filename: `${id}-song.mp3`,
    size_bytes: 1,
    mime_type: 'audio/mpeg',
    title: null,
    artist: null,
    album: null,
    duration_seconds: null,
    cover_art_url: null,
    created_at: '2026-11-17T00:00:00Z',
    ...over,
  };
}


describe('groupAlbums', () => {
  it('groups by artist + album, case-insensitively, unknown album last', () => {
    const groups = groupAlbums([
      t(1, { artist: 'Zed', album: 'B', title: 'b2', duration_seconds: 10 }),
      t(2, { artist: 'zed', album: 'b', title: 'b1', duration_seconds: 5, cover_art_url: '/c' }),
      t(3, { artist: 'Amy', album: 'A' }),
      t(4),
    ]);
    expect(groups.map((g) => `${g.artist}/${g.album}`)).toEqual([
      'Amy/A',
      'Zed/B',
      `${UNKNOWN_ARTIST}/${UNKNOWN_ALBUM}`,
    ]);
    const zed = groups[1]!;
    expect(zed.tracks.map((x) => x.file_id)).toEqual([2, 1]); // sorted by title
    expect(zed.coverFileId).toBe(2);
    expect(zed.durationSeconds).toBe(15);
  });
});

describe('groupArtists', () => {
  it('counts tracks and distinct albums, unknown artist last', () => {
    const groups = groupArtists([
      t(1, { artist: 'Bo', album: 'X' }),
      t(2, { artist: 'Bo', album: 'Y' }),
      t(3, { artist: 'Bo', album: 'x' }),
      t(4),
      t(5, { artist: 'Al' }),
    ]);
    expect(groups.map((g) => g.artist)).toEqual(['Al', 'Bo', UNKNOWN_ARTIST]);
    expect(groups[1]!.tracks).toHaveLength(3);
    expect(groups[1]!.albumCount).toBe(2);
  });
});
