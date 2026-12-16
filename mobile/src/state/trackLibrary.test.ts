import { describe, expect, test } from 'vitest';
import type { LibraryTrackInfo } from '@forge/sdk';
import { mergeTrackPages, nextTrackCursor } from './trackLibrary.ts';

function track(id: number): LibraryTrackInfo {
  return {
    file_id: id,
    filename: `t${id}.mp3`,
    size_bytes: 1,
    mime_type: 'audio/mpeg',
    title: null,
    artist: null,
    album: null,
    duration_seconds: null,
    cover_art_url: null,
    created_at: '2026-11-17T00:00:00Z',
  };
}

describe('mergeTrackPages', () => {
  test('appends a page in order', () => {
    const out = mergeTrackPages([track(1), track(2)], [track(3), track(4)]);
    expect(out.map((t) => t.file_id)).toEqual([1, 2, 3, 4]);
  });

  test('drops tracks already loaded and duplicates within the page', () => {
    const out = mergeTrackPages([track(1), track(2)], [track(2), track(3), track(3)]);
    expect(out.map((t) => t.file_id)).toEqual([1, 2, 3]);
  });

  test('does not mutate the existing list', () => {
    const existing = [track(1)];
    mergeTrackPages(existing, [track(2)]);
    expect(existing).toHaveLength(1);
  });

  test('empty first page', () => {
    expect(mergeTrackPages([], [])).toEqual([]);
  });
});

describe('nextTrackCursor', () => {
  const cursor = { created_at: '2026-11-17T00:52:52.773Z', id: 5 };

  test('returns the cursor when more pages exist', () => {
    expect(nextTrackCursor({ tracks: [], has_more: true, next_cursor: cursor })).toEqual(cursor);
  });

  test('null when has_more is false, even if a cursor is present', () => {
    expect(nextTrackCursor({ tracks: [], has_more: false, next_cursor: cursor })).toBeNull();
  });

  test('null when has_more is true but the cursor is missing', () => {
    expect(nextTrackCursor({ tracks: [], has_more: true })).toBeNull();
  });
});
