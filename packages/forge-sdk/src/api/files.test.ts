import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: { getUrlToken: vi.fn(), getBaseUrl: vi.fn(), get: vi.fn(), put: vi.fn(), del: vi.fn() },
}));
vi.mock('../configure.ts', () => ({ getApiClient: () => mockClient }));

import { fileCursorParams, filesApi } from './files.ts';

beforeEach(() => {
  mockClient.getUrlToken.mockReset();
  mockClient.getBaseUrl.mockReset();
  mockClient.getBaseUrl.mockReturnValue('');
  mockClient.get.mockReset();
  mockClient.get.mockResolvedValue({});
});

describe('filesApi.viewUrl', () => {
  test('embeds the token as a query param', () => {
    mockClient.getUrlToken.mockReturnValue('tok');
    expect(filesApi.viewUrl(7)).toBe('/api/v1/files/7/download?token=tok');
  });
  test('omits the token param when unauthenticated', () => {
    mockClient.getUrlToken.mockReturnValue(null);
    expect(filesApi.viewUrl(7)).toBe('/api/v1/files/7/download');
  });
  test('prepends the base URL', () => {
    mockClient.getBaseUrl.mockReturnValue('https://host');
    mockClient.getUrlToken.mockReturnValue('tok');
    expect(filesApi.viewUrl(7)).toBe('https://host/api/v1/files/7/download?token=tok');
  });
});

describe('fix 63: sorted file lists', () => {
  test('date (the default) sends no sort param', async () => {
    await filesApi.list(undefined, 50, 3, 'date');
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/files?limit=50&folder_id=3');
  });
  test('name sort pages with cursor_value', async () => {
    await filesApi.list(fileCursorParams({ created_at: 't', value: 'b.txt', id: 9 }), undefined, 3, 'name');
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/files?cursor_value=b.txt&cursor_id=9&folder_id=3&sort=name');
  });
  test('a date cursor keeps cursor_created_at', () => {
    expect(fileCursorParams({ created_at: '2026-12-10 10:00:00+00', id: 4 })).toEqual({
      cursor_created_at: '2026-12-10 10:00:00+00',
      cursor_id: 4,
    });
  });
  test('getFolder passes the sort', async () => {
    await filesApi.getFolder(7, 'size');
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/folders/7?sort=size');
    await filesApi.getFolder(7);
    expect(mockClient.get).toHaveBeenLastCalledWith('/api/v1/folders/7');
  });
});

describe('L4: guest-shareable media and share-link revoke', () => {
  test('marks one file', async () => {
    await filesApi.setGuestShareable(5, true);
    expect(mockClient.put).toHaveBeenCalledWith('/api/v1/files/5/guest-shareable', { guest_shareable: true });
  });
  test('marks a folder tree', async () => {
    await filesApi.setFolderGuestShareable(8, false);
    expect(mockClient.put).toHaveBeenCalledWith('/api/v1/folders/8/guest-shareable', { guest_shareable: false });
  });
  test('revokes a file\'s share links', async () => {
    await filesApi.revokeShareLinks(5);
    expect(mockClient.del).toHaveBeenCalledWith('/api/v1/files/5/share');
  });
});
