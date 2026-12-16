import { beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: { get: vi.fn(), post: vi.fn() },
}));

vi.mock('../configure.ts', () => ({
  getApiClient: () => mockClient,
}));

import { chatApi } from './chat.ts';

const base = {
  id: 1,
  channel_id: 2,
  sender_id: 3,
  sender_name: 'alice',
  content: 'x',
  created_at: '2026-12-08T00:00:00Z',
  edited_at: null,
};

beforeEach(() => {
  mockClient.get.mockReset();
  mockClient.post.mockReset();
});

// AC-77: the SDK Message keeps the sender's display name and avatar path.
describe('chatApi message mapping (AC-77)', () => {
  test('listMessages keeps sender display name and avatar path', async () => {
    mockClient.get.mockResolvedValue({
      messages: [{ ...base, sender_display_name: 'Alice', sender_avatar: '/api/v1/users/3/avatar' }],
      has_more: false,
    });
    const { messages } = await chatApi.listMessages(2);
    expect(messages[0]!.senderDisplayName).toBe('Alice');
    expect(messages[0]!.senderAvatarPath).toBe('/api/v1/users/3/avatar');
  });

  test('sendMessage maps missing fields to null', async () => {
    mockClient.post.mockResolvedValue(base);
    const m = await chatApi.sendMessage(2, 'x');
    expect(m.senderDisplayName).toBeNull();
    expect(m.senderAvatarPath).toBeNull();
  });
});
