import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: { get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn() },
}));

vi.mock('../configure.ts', () => ({
  getApiClient: () => mockClient,
}));

import { coversApi } from './covers.ts';

beforeEach(() => {
  mockClient.get.mockReset();
  mockClient.put.mockReset();
});

describe('fix 54: coversApi.shades', () => {
  test('asks for the keys once each and returns key -> shade', async () => {
    mockClient.get.mockResolvedValue({ type: 'project', shades: { '1': 0, '2': 1 } });
    const res = await coversApi.shades('project', ['1', '2', '1']);
    expect(mockClient.get).toHaveBeenCalledTimes(1);
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/covers?type=project&keys=1%2C2');
    expect(res).toEqual({ '1': 0, '2': 1 });
  });

  test('no keys: no call', async () => {
    expect(await coversApi.shades('album', [])).toEqual({});
    expect(mockClient.get).not.toHaveBeenCalled();
  });

  test('splits long lists into calls of 200 keys', async () => {
    const keys = Array.from({ length: 450 }, (_, i) => String(i));
    mockClient.get.mockImplementation(async (path: string) => {
      const q = new URLSearchParams(path.split('?')[1]);
      const ks = q.get('keys')!.split(',');
      return { type: 'folder', shades: Object.fromEntries(ks.map((k) => [k, Number(k) % 12])) };
    });
    const res = await coversApi.shades('folder', keys);
    expect(mockClient.get).toHaveBeenCalledTimes(3);
    const sizes = mockClient.get.mock.calls.map(
      ([p]) => new URLSearchParams((p as string).split('?')[1]).get('keys')!.split(',').length,
    );
    expect(sizes).toEqual([200, 200, 50]);
    expect(Object.keys(res)).toHaveLength(450);
    expect(res['449']).toBe(449 % 12);
  });
});

describe('fix 54: coversApi.setShade', () => {
  test('PUTs the shade for one item', async () => {
    mockClient.put.mockResolvedValue({ type: 'album', key: 'al-00ab', shade: 4 });
    expect(await coversApi.setShade('album', 'al-00ab', 4)).toBe(4);
    expect(mockClient.put).toHaveBeenCalledWith('/api/v1/covers/album/al-00ab', { shade: 4 });
  });
});
