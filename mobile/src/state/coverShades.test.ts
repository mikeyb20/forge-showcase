import { describe, expect, it } from 'vitest';
import { coverKey } from '@forge/sdk';
import { trackAlbumCover, UNKNOWN_ALBUM, UNKNOWN_ARTIST } from './coverShades.ts';

describe('fix 70: trackAlbumCover', () => {
  it('uses the web album key (artist + album) so both apps share a shade', () => {
    const c = trackAlbumCover({ artist: 'Band', album: 'Record' });
    expect(c).toEqual({ key: coverKey({ artist: 'Band', album: 'Record' }), name: 'Record' });
  });

  it('tracks of one album share a key', () => {
    expect(trackAlbumCover({ artist: 'Band', album: 'Record' }).key).toBe(
      trackAlbumCover({ artist: ' band', album: ' record ' }).key,
    );
  });

  it('missing artist or album: the web fallbacks ("Unknown artist" / "Unknown album")', () => {
    const c = trackAlbumCover({ artist: null, album: '  ' });
    expect(c.name).toBe(UNKNOWN_ALBUM);
    expect(c.key).toBe(coverKey({ artist: UNKNOWN_ARTIST, album: UNKNOWN_ALBUM }));
  });
});
