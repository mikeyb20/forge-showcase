import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const { mockClient } = vi.hoisted(() => ({
  mockClient: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), del: vi.fn() },
}));

vi.mock('../configure.ts', () => ({
  getApiClient: () => mockClient,
}));

import {
  assistantApi,
  assistantReplyExpired,
  mapAssistantConversation,
  mapAssistantReply,
  mapAssistantStoredMessage,
} from './assistant.ts';

const rawConversation = {
  id: 4,
  title: 'Garden plans',
  created_at: '2026-12-08T10:00:00.000Z',
  updated_at: '2026-12-08T10:05:00.000Z',
  archived: false,
  preview: 'Opening Calendar.',
};

beforeEach(() => {
  for (const fn of Object.values(mockClient)) fn.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('conversation mapping', () => {
  test('maps a conversation to camelCase', () => {
    expect(mapAssistantConversation(rawConversation)).toEqual({
      id: 4,
      title: 'Garden plans',
      createdAt: '2026-12-08T10:00:00.000Z',
      updatedAt: '2026-12-08T10:05:00.000Z',
      archived: false,
      preview: 'Opening Calendar.',
    });
  });

  test('rejects a conversation without an id or title', () => {
    expect(() => mapAssistantConversation({ ...rawConversation, id: '4' })).toThrow();
    expect(() => mapAssistantConversation({ ...rawConversation, title: null })).toThrow();
    expect(() => mapAssistantConversation(null)).toThrow();
  });

  test('maps stored user, assistant and failed turns', () => {
    const user = mapAssistantStoredMessage({
      id: 1, conversation_id: 4, role: 'user', content: 'open calendar', reply: null,
      request_id: null, created_at: '2026-12-08T10:00:00.000Z',
    });
    expect(user).toMatchObject({ id: 1, conversationId: 4, role: 'user', reply: null, failed: false });

    const assistant = mapAssistantStoredMessage({
      id: 2, conversation_id: 4, role: 'assistant', content: 'Opening Calendar.',
      reply: {
        status: 'done', skill: 'navigate', tier: 'read', message: 'Opening Calendar.',
        data: { kind: 'navigate', page: { key: 'calendar', path: '/calendar', label: 'Calendar' } },
        model: 'Fake (local)', provider: 'local', request_id: 'r1',
      },
      request_id: 'r1', created_at: '2026-12-08T10:00:01.000Z',
    });
    expect(assistant.reply?.page?.path).toBe('/calendar');
    expect(assistant.reply?.requestId).toBe('r1');
    expect(assistant.requestId).toBe('r1');
    expect(assistant.failed).toBe(false);

    const failed = mapAssistantStoredMessage({
      id: 3, conversation_id: 4, role: 'assistant', content: 'model down',
      reply: { status: 'error', message: 'model down' }, request_id: null,
      created_at: '2026-12-08T10:00:02.000Z',
    });
    expect(failed).toMatchObject({ failed: true, reply: null, content: 'model down' });
  });

  test('(fix list 36) the saved thumbs come back on the message and its reply', () => {
    const base = {
      id: 2, conversation_id: 4, role: 'assistant', content: 'Hi',
      reply: { status: 'done', skill: 'help', tier: 'read', message: 'Hi' },
      request_id: 'r9', created_at: '2026-12-08T10:00:01.000Z',
    };
    const up = mapAssistantStoredMessage({ ...base, rating: 1 });
    expect(up.rating).toBe(1);
    expect(up.reply?.rating).toBe(1);
    // The stored reply JSON had no request_id: the message's id is used for the thumbs.
    expect(up.reply?.requestId).toBe('r9');
    expect(mapAssistantStoredMessage({ ...base, rating: -1 }).reply?.rating).toBe(-1);
    expect(mapAssistantStoredMessage({ ...base, rating: null }).reply?.rating).toBe(0);
    expect(mapAssistantStoredMessage(base).rating).toBe(0); // older server: no field
    expect(mapAssistantStoredMessage({ ...base, rating: 5 }).rating).toBe(0);
  });

  test('a stored reply the client cannot render keeps its text and drops the card', () => {
    const odd = mapAssistantStoredMessage({
      id: 5, conversation_id: 4, role: 'assistant', content: 'hm', reply: { status: 'weird' },
      request_id: null, created_at: '2026-12-08T10:00:00.000Z',
    });
    expect(odd).toMatchObject({ reply: null, failed: false, content: 'hm' });
  });

  test('stored confirm cards (no token) are expired; live ones are not', () => {
    const base = { skill: 'delete_note', tier: 'confirm', message: 'Delete "x"?' };
    expect(assistantReplyExpired(mapAssistantReply({ ...base, status: 'needs_confirmation' }))).toBe(true);
    expect(
      assistantReplyExpired(
        mapAssistantReply({ ...base, status: 'needs_confirmation', confirm_token: 'tok' }),
      ),
    ).toBe(false);
    const choices = (withToken: boolean) =>
      mapAssistantReply({
        status: 'done', skill: 'done_todo', tier: 'confirm', message: 'Which one?',
        data: {
          kind: 'choices', action: 'todo_done',
          choices: [{ label: 'a', ...(withToken ? { confirm_token: 't1' } : {}) }],
        },
      });
    expect(assistantReplyExpired(choices(false))).toBe(true);
    expect(assistantReplyExpired(choices(true))).toBe(false);
    expect(
      assistantReplyExpired(mapAssistantReply({ status: 'done', skill: 'x', tier: 'read', message: 'ok' })),
    ).toBe(false);
  });
});

describe('conversation endpoints', () => {
  test('lists with search, cursor and limit; maps the page', async () => {
    mockClient.get.mockResolvedValue({ items: [rawConversation], has_more: true, next_cursor: 'c1' });
    const page = await assistantApi.conversations({ q: ' garden ', cursor: 'c0', limit: 20 });
    expect(mockClient.get).toHaveBeenCalledWith(
      '/api/v1/assistant/conversations?q=garden&cursor=c0&limit=20',
    );
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).toBe('c1');
    expect(page.items[0]!.title).toBe('Garden plans');
  });

  test('lists without a query and with no next page', async () => {
    mockClient.get.mockResolvedValue({ items: [], has_more: false });
    const page = await assistantApi.conversations();
    expect(mockClient.get).toHaveBeenCalledWith('/api/v1/assistant/conversations');
    expect(page).toEqual({ items: [], hasMore: false, nextCursor: null });
  });

  test('creates, renames, deletes', async () => {
    mockClient.post.mockResolvedValue({ ...rawConversation, title: '' });
    expect((await assistantApi.createConversation()).title).toBe('');
    expect(mockClient.post).toHaveBeenCalledWith('/api/v1/assistant/conversations', {});

    mockClient.patch.mockResolvedValue({ ...rawConversation, title: 'New' });
    expect((await assistantApi.updateConversation(4, { title: 'New' })).title).toBe('New');
    expect(mockClient.patch).toHaveBeenCalledWith('/api/v1/assistant/conversations/4', { title: 'New' });

    mockClient.del.mockResolvedValue(undefined);
    await assistantApi.deleteConversation(4);
    expect(mockClient.del).toHaveBeenCalledWith('/api/v1/assistant/conversations/4');
  });

  test('pages messages with a cursor', async () => {
    mockClient.get.mockResolvedValue({ items: [], has_more: false });
    await assistantApi.conversationMessages(4, { cursor: 'x,1', limit: 50 });
    expect(mockClient.get).toHaveBeenCalledWith(
      '/api/v1/assistant/conversations/4/messages?cursor=x%2C1&limit=50',
    );
  });

  test('ask with a conversation sends its id, no history, and reports the conversation', async () => {
    vi.useFakeTimers();
    mockClient.post.mockResolvedValue({
      job_id: 'j1', poll_after_ms: 200, conversation: { ...rawConversation, title: 'Open calendar' },
    });
    mockClient.get.mockResolvedValue({ status: 'done', skill: 'x', tier: 'read', message: 'ok' });
    const onConversation = vi.fn();
    const p = assistantApi.ask(
      { message: 'open calendar', conversationId: 4, history: [{ role: 'user', content: 'old' }] },
      new Date(2026, 11, 8, 9, 0),
      { onConversation },
    );
    await vi.advanceTimersByTimeAsync(500);
    await p;
    const body = mockClient.post.mock.calls[0]![1] as Record<string, unknown>;
    expect(body.conversation_id).toBe(4);
    expect(body.history).toBeUndefined();
    expect(onConversation).toHaveBeenCalledWith(expect.objectContaining({ id: 4, title: 'Open calendar' }));
  });

  test('confirm passes the conversation id only when given', async () => {
    mockClient.post.mockResolvedValue({ status: 'done', skill: 'x', tier: 'confirm', message: 'Done' });
    await assistantApi.confirm('tok');
    expect(mockClient.post).toHaveBeenLastCalledWith('/api/v1/assistant/confirm', { token: 'tok' });
    await assistantApi.confirm('tok', 4);
    expect(mockClient.post).toHaveBeenLastCalledWith('/api/v1/assistant/confirm', {
      token: 'tok',
      conversation_id: 4,
    });
  });
});
