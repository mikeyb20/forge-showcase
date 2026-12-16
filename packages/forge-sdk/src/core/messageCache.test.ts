import { describe, expect, test } from 'vitest';
import { MessageCache } from './messageCache.ts';
import type { Message } from '../types/chat.ts';

function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: 1,
    channelId: 1,
    senderId: 10,
    senderName: 'alice',
    content: 'hello',
    createdAt: '2026-04-19T10:00:00Z',
    editedAt: null,
    ...overrides,
  };
}

describe('MessageCache getItems / getEntry', () => {
  test('empty channel returns empty items and default entry', () => {
    const cache = new MessageCache();
    expect(cache.getItems(1)).toEqual([]);
    const entry = cache.getEntry(1);
    expect(entry.items).toEqual([]);
    expect(entry.hasMore).toBe(false);
    expect(entry.nextCursor).toBeUndefined();
    expect(entry.loaded).toBe(false);
  });
});

describe('MessageCache append', () => {
  test('single append adds the item', () => {
    const cache = new MessageCache();
    cache.append(1, makeMessage({ id: 100 }));
    expect(cache.getItems(1)).toHaveLength(1);
    expect(cache.getItems(1)[0]!.id).toBe(100);
  });

  test('multiple appends preserve insertion order', () => {
    const cache = new MessageCache();
    cache.append(1, makeMessage({ id: 1 }));
    cache.append(1, makeMessage({ id: 2 }));
    cache.append(1, makeMessage({ id: 3 }));
    expect(cache.getItems(1).map((m) => m.id)).toEqual([1, 2, 3]);
  });

  test('per-channel isolation — channel 1 does not leak into channel 2', () => {
    const cache = new MessageCache();
    cache.append(1, makeMessage({ id: 100 }));
    cache.append(2, makeMessage({ id: 200 }));
    expect(cache.getItems(1).map((m) => m.id)).toEqual([100]);
    expect(cache.getItems(2).map((m) => m.id)).toEqual([200]);
  });
});

describe('MessageCache hasById', () => {
  test('returns true when message is present', () => {
    const cache = new MessageCache();
    cache.append(1, makeMessage({ id: 100 }));
    expect(cache.hasById(1, 100)).toBe(true);
  });

  test('returns false when message is absent', () => {
    const cache = new MessageCache();
    cache.append(1, makeMessage({ id: 100 }));
    expect(cache.hasById(1, 999)).toBe(false);
    expect(cache.hasById(2, 100)).toBe(false);
  });
});

describe('MessageCache prepend', () => {
  test('prepends items and updates hasMore + nextCursor', () => {
    const cache = new MessageCache();
    cache.append(1, makeMessage({ id: 5 }));
    cache.append(1, makeMessage({ id: 6 }));
    cache.prepend(
      1,
      [makeMessage({ id: 3 }), makeMessage({ id: 4 })],
      true,
      99,
    );
    expect(cache.getItems(1).map((m) => m.id)).toEqual([3, 4, 5, 6]);
    const entry = cache.getEntry(1);
    expect(entry.hasMore).toBe(true);
    expect(entry.nextCursor).toBe(99);
  });
});

describe('MessageCache resolveOptimistic', () => {
  test('swaps the optimistic message with the real one by tempId', () => {
    const cache = new MessageCache();
    cache.append(
      1,
      makeMessage({ id: -1, tempId: 'abc', isPending: true, content: 'optimistic' }),
    );
    const ok = cache.resolveOptimistic(1, 'abc', makeMessage({ id: 555, content: 'confirmed' }));
    expect(ok).toBe(true);
    expect(cache.getItems(1)).toHaveLength(1);
    expect(cache.getItems(1)[0]!.id).toBe(555);
    expect(cache.getItems(1)[0]!.content).toBe('confirmed');
  });

  test('returns false when tempId not found', () => {
    const cache = new MessageCache();
    cache.append(1, makeMessage({ id: -1, tempId: 'abc', isPending: true }));
    expect(cache.resolveOptimistic(1, 'xyz', makeMessage({ id: 555 }))).toBe(false);
    expect(cache.getItems(1)[0]!.tempId).toBe('abc');
  });
});

describe('MessageCache resolveOptimisticBySender', () => {
  test('updates first pending by sender with server id; clears isPending', () => {
    const cache = new MessageCache();
    cache.append(1, makeMessage({ id: 50, senderId: 10 }));
    cache.append(1, makeMessage({ id: -1, senderId: 10, isPending: true, tempId: 't1' }));
    cache.append(1, makeMessage({ id: -1, senderId: 10, isPending: true, tempId: 't2' }));
    const ok = cache.resolveOptimisticBySender(1, 10, 100);
    expect(ok).toBe(true);
    const items = cache.getItems(1);
    // First pending (tempId t1) is the one that gets resolved
    expect(items[1]!.id).toBe(100);
    expect(items[1]!.isPending).toBeUndefined();
    // Second pending still pending
    expect(items[2]!.id).toBe(-1);
    expect(items[2]!.isPending).toBe(true);
  });

  test('ignores non-pending messages', () => {
    const cache = new MessageCache();
    cache.append(1, makeMessage({ id: 50, senderId: 10 }));
    expect(cache.resolveOptimisticBySender(1, 10, 100)).toBe(false);
  });

  test('ignores pending messages from a different sender', () => {
    const cache = new MessageCache();
    cache.append(1, makeMessage({ id: -1, senderId: 20, isPending: true, tempId: 't1' }));
    expect(cache.resolveOptimisticBySender(1, 10, 100)).toBe(false);
    expect(cache.getItems(1)[0]!.id).toBe(-1);
  });

  test('returns false if no pending messages at all', () => {
    const cache = new MessageCache();
    expect(cache.resolveOptimisticBySender(1, 10, 100)).toBe(false);
  });
});

describe('MessageCache update', () => {
  test('patches matching message and returns true', () => {
    const cache = new MessageCache();
    cache.append(1, makeMessage({ id: 100, content: 'original' }));
    const ok = cache.update(1, 100, { content: 'edited', editedAt: '2026-04-19T10:01:00Z' });
    expect(ok).toBe(true);
    expect(cache.getItems(1)[0]!.content).toBe('edited');
    expect(cache.getItems(1)[0]!.editedAt).toBe('2026-04-19T10:01:00Z');
  });

  test('returns false for unknown id', () => {
    const cache = new MessageCache();
    cache.append(1, makeMessage({ id: 100 }));
    expect(cache.update(1, 999, { content: 'nope' })).toBe(false);
    expect(cache.getItems(1)[0]!.content).toBe('hello');
  });
});

describe('MessageCache remove', () => {
  test('removes matching message and returns true', () => {
    const cache = new MessageCache();
    cache.append(1, makeMessage({ id: 100 }));
    cache.append(1, makeMessage({ id: 200 }));
    const ok = cache.remove(1, 100);
    expect(ok).toBe(true);
    expect(cache.getItems(1).map((m) => m.id)).toEqual([200]);
  });

  test('returns false for unknown id; items unchanged', () => {
    const cache = new MessageCache();
    cache.append(1, makeMessage({ id: 100 }));
    expect(cache.remove(1, 999)).toBe(false);
    expect(cache.getItems(1)).toHaveLength(1);
  });
});

describe('MessageCache removeByTempId', () => {
  test('removes optimistic message by tempId', () => {
    const cache = new MessageCache();
    cache.append(1, makeMessage({ id: -1, tempId: 'abc', isPending: true }));
    expect(cache.removeByTempId(1, 'abc')).toBe(true);
    expect(cache.getItems(1)).toHaveLength(0);
  });

  test('returns false if tempId not found', () => {
    const cache = new MessageCache();
    cache.append(1, makeMessage({ id: -1, tempId: 'abc', isPending: true }));
    expect(cache.removeByTempId(1, 'xyz')).toBe(false);
    expect(cache.getItems(1)).toHaveLength(1);
  });
});

describe('MessageCache replace', () => {
  test('replaces items + meta and marks loaded', () => {
    const cache = new MessageCache();
    cache.append(1, makeMessage({ id: 1 }));
    cache.replace(1, [makeMessage({ id: 10 }), makeMessage({ id: 11 })], true, 50);
    const entry = cache.getEntry(1);
    expect(entry.items.map((m) => m.id)).toEqual([10, 11]);
    expect(entry.hasMore).toBe(true);
    expect(entry.nextCursor).toBe(50);
    expect(entry.loaded).toBe(true);
  });
});

describe('MessageCache refetch', () => {
  test('preserves isPending messages, replaces the rest', () => {
    const cache = new MessageCache();
    cache.append(1, makeMessage({ id: 100 }));
    cache.append(1, makeMessage({ id: -1, tempId: 't1', isPending: true }));
    cache.refetch(
      1,
      [makeMessage({ id: 200 }), makeMessage({ id: 201 })],
      false,
      undefined,
    );
    const items = cache.getItems(1);
    expect(items.map((m) => m.id)).toEqual([200, 201, -1]);
    expect(items[2]!.isPending).toBe(true);
  });
});

describe('MessageCache markNoMore / markLoaded', () => {
  test('markNoMore flips hasMore to false', () => {
    const cache = new MessageCache();
    cache.prepend(1, [makeMessage({ id: 1 })], true, 99);
    expect(cache.getEntry(1).hasMore).toBe(true);
    cache.markNoMore(1);
    expect(cache.getEntry(1).hasMore).toBe(false);
  });

  test('markLoaded flips loaded to true', () => {
    const cache = new MessageCache();
    expect(cache.getEntry(1).loaded).toBe(false);
    cache.markLoaded(1);
    expect(cache.getEntry(1).loaded).toBe(true);
  });
});

describe('MessageCache deleteChannel', () => {
  test('removes channel entry; subsequent access creates fresh empty entry', () => {
    const cache = new MessageCache();
    cache.append(1, makeMessage({ id: 100 }));
    cache.deleteChannel(1);
    const entry = cache.getEntry(1);
    expect(entry.items).toEqual([]);
    expect(entry.loaded).toBe(false);
  });
});
