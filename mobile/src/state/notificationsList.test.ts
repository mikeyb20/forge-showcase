import { describe, expect, test } from 'vitest';
import {
  appendPage,
  emptyPage,
  markAllItemsRead,
  markOneItemRead,
} from './notificationsList.ts';
import type { Notification } from '@forge/sdk';

const n = (id: number, isRead = false): Notification => ({
  id,
  user_id: 1,
  type: 'chat:message',
  title: `t${id}`,
  body: `b${id}`,
  target_url: `/chat/${id}`,
  is_read: isRead,
  created_at: '2026-04-30T00:00:00Z',
});

describe('emptyPage', () => {
  test('returns empty + no cursor + no more', () => {
    expect(emptyPage()).toEqual({ items: [], cursor: undefined, hasMore: false });
  });
});

describe('appendPage', () => {
  test('appends items and overwrites cursor + hasMore from new page', () => {
    const prev = { items: [n(1)], cursor: 'c0', hasMore: true };
    const next = { items: [n(2), n(3)], cursor: 'c1', hasMore: false };
    expect(appendPage(prev, next)).toEqual({
      items: [n(1), n(2), n(3)],
      cursor: 'c1',
      hasMore: false,
    });
  });

  test('appending an empty page preserves prev items but updates cursor/hasMore', () => {
    const prev = { items: [n(1)], cursor: 'c0', hasMore: true };
    const next = { items: [], cursor: undefined, hasMore: false };
    expect(appendPage(prev, next)).toEqual({
      items: [n(1)],
      cursor: undefined,
      hasMore: false,
    });
  });
});

describe('markAllItemsRead', () => {
  test('flips is_read on every item', () => {
    const result = markAllItemsRead([n(1), n(2, true)]);
    expect(result.every((x) => x.is_read)).toBe(true);
    expect(result[0]!.title).toBe('t1');
  });

  test('returns a new array (does not mutate input)', () => {
    const input = [n(1)];
    const result = markAllItemsRead(input);
    expect(result).not.toBe(input);
    expect(input[0]!.is_read).toBe(false);
  });
});

describe('markOneItemRead', () => {
  test('marks only the matching id', () => {
    const result = markOneItemRead([n(1), n(2)], 2);
    expect(result[0]!.is_read).toBe(false);
    expect(result[1]!.is_read).toBe(true);
  });

  test('no match returns equivalent items', () => {
    const result = markOneItemRead([n(1), n(2)], 99);
    expect(result.every((x) => !x.is_read)).toBe(true);
  });
});
