import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: { get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn() },
}));

vi.mock('../configure.ts', () => ({
  getApiClient: () => mockClient,
}));

import { remindersApi } from './reminders.ts';

beforeEach(() => {
  mockClient.get.mockReset();
  mockClient.put.mockReset();
});

describe('remindersApi.get', () => {
  test('GETs the event reminders path and returns offsets', async () => {
    mockClient.get.mockResolvedValue({ offsets: [10, 1440] });
    const res = await remindersApi.get(7);
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/events/7/reminders');
    expect(res.offsets).toEqual([10, 1440]);
  });
});

describe('remindersApi.set', () => {
  test('PUTs the offsets body and returns the echoed offsets', async () => {
    mockClient.put.mockResolvedValue({ offsets: [10, 1440] });
    const res = await remindersApi.set(7, { offsets: [1440, 10] });
    expect(mockClient.put).toHaveBeenCalledWith('/api/v1/events/7/reminders', {
      offsets: [1440, 10],
    });
    expect(res.offsets).toEqual([10, 1440]);
  });
});
