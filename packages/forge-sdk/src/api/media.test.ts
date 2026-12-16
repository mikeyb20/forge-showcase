import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: {
    ensureFreshToken: vi.fn(),
    getUrlToken: vi.fn(),
    getBaseUrl: vi.fn(),
    get: vi.fn(),
  },
}));

vi.mock('../configure.ts', () => ({
  getApiClient: () => mockClient,
}));

import { mediaApi } from './media.ts';
import type { PlaylistTrackInfo } from '../types/media.ts';

beforeEach(() => {
  mockClient.ensureFreshToken.mockReset();
  mockClient.getUrlToken.mockReset();
  mockClient.getBaseUrl.mockReset();
  mockClient.getBaseUrl.mockReturnValue('');
  mockClient.get.mockReset();
});

describe('mediaApi.listTracks', () => {
  test('first page has no query string', async () => {
    mockClient.get.mockResolvedValue({ tracks: [], has_more: false });
    await mediaApi.listTracks();
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/media/tracks');
  });

  test('passes cursor and limit', async () => {
    mockClient.get.mockResolvedValue({ tracks: [], has_more: false });
    await mediaApi.listTracks({ created_at: '2026-11-17T00:52:52.773Z', id: 5 }, 50);
    expect(mockClient.get).toHaveBeenCalledWith(
      '/api/v1/media/tracks?cursor_created_at=2026-11-17T00%3A52%3A52.773Z&cursor_id=5&limit=50',
    );
  });
});

describe('mediaApi.getStreamUrl', () => {
  test('returns URL with current token after ensureFreshToken resolves', async () => {
    mockClient.ensureFreshToken.mockResolvedValue('tok');
    mockClient.getUrlToken.mockReturnValue('tok');
    const url = await mediaApi.getStreamUrl(42);
    expect(url).toBe('/api/v1/media/42/stream?token=tok');
    expect(mockClient.ensureFreshToken).toHaveBeenCalledTimes(1);
  });

  test('awaits ensureFreshToken before reading the token', async () => {
    const order: string[] = [];
    mockClient.ensureFreshToken.mockImplementation(async () => {
      order.push('ensureFreshToken');
    });
    mockClient.getUrlToken.mockImplementation(() => {
      order.push('getUrlToken');
      return 'fresh';
    });
    const url = await mediaApi.getStreamUrl(7);
    expect(order).toEqual(['ensureFreshToken', 'getUrlToken']);
    expect(url).toBe('/api/v1/media/7/stream?token=fresh');
  });

  test('omits ?token query when no token is available', async () => {
    mockClient.ensureFreshToken.mockResolvedValue(null);
    mockClient.getUrlToken.mockReturnValue(null);
    const url = await mediaApi.getStreamUrl(99);
    expect(url).toBe('/api/v1/media/99/stream');
  });
});

describe('mediaApi.streamUrl + coverUrl baseUrl prepending', () => {
  test('prepends configured baseUrl when non-empty', () => {
    mockClient.getBaseUrl.mockReturnValue('http://10.0.2.2:8080');
    mockClient.getUrlToken.mockReturnValue('abc');
    expect(mediaApi.streamUrl(7)).toBe(
      'http://10.0.2.2:8080/api/v1/media/7/stream?token=abc',
    );
    expect(mediaApi.coverUrl(7)).toBe(
      'http://10.0.2.2:8080/api/v1/media/7/cover?token=abc',
    );
  });

  test('returns relative URL when baseUrl is empty (web same-origin)', () => {
    mockClient.getBaseUrl.mockReturnValue('');
    mockClient.getUrlToken.mockReturnValue('abc');
    expect(mediaApi.streamUrl(3)).toBe('/api/v1/media/3/stream?token=abc');
    expect(mediaApi.coverUrl(3)).toBe('/api/v1/media/3/cover?token=abc');
  });
});

describe('mediaApi.buildTrackFromPlaylist', () => {
  const baseInfo: PlaylistTrackInfo = {
    file_id: 12,
    position: 0,
    filename: 'song.mp3',
    size_bytes: 1234,
    mime_type: 'audio/mpeg',
    title: 'Song Title',
    artist: 'Artist',
    album: 'Album',
    duration_seconds: 180,
    cover_art_url: '/api/v1/media/12/cover',
  };

  test('maps fields and builds cover URL when cover_art_url is present', () => {
    mockClient.getBaseUrl.mockReturnValue('');
    mockClient.getUrlToken.mockReturnValue('t');
    const track = mediaApi.buildTrackFromPlaylist(baseInfo);
    expect(track).toEqual({
      fileId: 12,
      filename: 'song.mp3',
      title: 'Song Title',
      artist: 'Artist',
      album: 'Album',
      durationSeconds: 180,
      coverArtUrl: '/api/v1/media/12/cover?token=t',
      streamUrl: '/api/v1/media/12/stream?token=t',
    });
  });

  test('coverArtUrl is null when cover_art_url is null', () => {
    mockClient.getBaseUrl.mockReturnValue('');
    mockClient.getUrlToken.mockReturnValue('t');
    const track = mediaApi.buildTrackFromPlaylist({ ...baseInfo, cover_art_url: null });
    expect(track.coverArtUrl).toBeNull();
    expect(track.streamUrl).toBe('/api/v1/media/12/stream?token=t');
  });
});
