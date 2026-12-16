import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: {
    get: vi.fn(),
    getUrlToken: vi.fn(),
    getBaseUrl: vi.fn(),
  },
}));

vi.mock('../configure.ts', () => ({
  getApiClient: () => mockClient,
}));

import { imagesApi } from './images.ts';

beforeEach(() => {
  mockClient.get.mockReset();
  mockClient.getUrlToken.mockReset();
  mockClient.getBaseUrl.mockReset();
  mockClient.getBaseUrl.mockReturnValue('');
});

describe('imagesApi.thumbnailUrl', () => {
  test('embeds the access token as a query param', () => {
    mockClient.getUrlToken.mockReturnValue('tok123');
    expect(imagesApi.thumbnailUrl(5)).toBe('/api/v1/files/5/thumbnail?token=tok123');
  });

  test('omits the token param when there is no access token', () => {
    mockClient.getUrlToken.mockReturnValue('');
    expect(imagesApi.thumbnailUrl(5)).toBe('/api/v1/files/5/thumbnail');
  });

  test('prepends the base URL', () => {
    mockClient.getBaseUrl.mockReturnValue('https://h.example');
    mockClient.getUrlToken.mockReturnValue('');
    expect(imagesApi.thumbnailUrl(9)).toBe('https://h.example/api/v1/files/9/thumbnail');
  });
});

describe('imagesApi.getImageMeta', () => {
  test('calls the image-meta path and maps snake_case → camelCase', async () => {
    mockClient.get.mockResolvedValue({
      file_id: 5,
      width: 1920,
      height: 1080,
      orientation: 6,
      taken_at: '2024-06-01T12:30:45Z',
      camera_make: 'Canon',
      camera_model: 'EOS 5D',
      thumbnail_url: '/api/v1/files/5/thumbnail',
    });
    const res = await imagesApi.getImageMeta(5);
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/files/5/image-meta');
    expect(res).toEqual({
      fileId: 5,
      width: 1920,
      height: 1080,
      orientation: 6,
      takenAt: '2024-06-01T12:30:45Z',
      cameraMake: 'Canon',
      cameraModel: 'EOS 5D',
      thumbnailUrl: '/api/v1/files/5/thumbnail',
    });
  });

  test('preserves null metadata fields', async () => {
    mockClient.get.mockResolvedValue({
      file_id: 7,
      width: null,
      height: null,
      orientation: 1,
      taken_at: null,
      camera_make: null,
      camera_model: null,
      thumbnail_url: '/api/v1/files/7/thumbnail',
    });
    const res = await imagesApi.getImageMeta(7);
    expect(res.width).toBeNull();
    expect(res.takenAt).toBeNull();
    expect(res.orientation).toBe(1);
  });
});

describe('imagesApi.fullImageUrl', () => {
  test('embeds the access token as a query param', () => {
    mockClient.getUrlToken.mockReturnValue('tok123');
    expect(imagesApi.fullImageUrl(9)).toBe('/api/v1/files/9/download?token=tok123');
  });

  test('omits the token param when there is no access token', () => {
    mockClient.getUrlToken.mockReturnValue('');
    expect(imagesApi.fullImageUrl(9)).toBe('/api/v1/files/9/download');
  });

  test('prepends the base URL', () => {
    mockClient.getBaseUrl.mockReturnValue('https://h.example');
    mockClient.getUrlToken.mockReturnValue('');
    expect(imagesApi.fullImageUrl(9)).toBe('https://h.example/api/v1/files/9/download');
  });
});

describe('imagesApi.listImages', () => {
  const rawItem = {
    file_id: 5,
    filename: 'a.jpg',
    mime_type: 'image/jpeg',
    size_bytes: 12345,
    width: 1920,
    height: 1080,
    orientation: 1,
    taken_at: '2026-06-02T12:00:00Z',
    created_at: '2026-06-02T12:30:00Z',
    camera_make: 'Canon',
    camera_model: 'EOS',
    thumbnail_url: '/api/v1/files/5/thumbnail',
  };

  test('requests the default path and maps snake_case → camelCase', async () => {
    mockClient.get.mockResolvedValue({
      images: [rawItem],
      has_more: true,
      next_cursor: '2026-06-02T12:00:00,5',
    });
    const res = await imagesApi.listImages({ limit: 60 });
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/images?limit=60');
    expect(res.hasMore).toBe(true);
    expect(res.nextCursor).toBe('2026-06-02T12:00:00,5');
    expect(res.images[0]).toEqual({
      fileId: 5,
      filename: 'a.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 12345,
      width: 1920,
      height: 1080,
      orientation: 1,
      takenAt: '2026-06-02T12:00:00Z',
      createdAt: '2026-06-02T12:30:00Z',
      cameraMake: 'Canon',
      cameraModel: 'EOS',
      thumbnailUrl: '/api/v1/files/5/thumbnail',
    });
  });

  test('forwards the cursor (URLSearchParams encodes the comma)', async () => {
    mockClient.get.mockResolvedValue({ images: [], has_more: false });
    await imagesApi.listImages({ cursor: 'X,5', limit: 10 });
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/images?limit=10&cursor=X%2C5');
  });

  test('defaults nextCursor to null when absent', async () => {
    mockClient.get.mockResolvedValue({ images: [], has_more: false });
    const res = await imagesApi.listImages();
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/images');
    expect(res.nextCursor).toBeNull();
    expect(res.images).toEqual([]);
  });
});
