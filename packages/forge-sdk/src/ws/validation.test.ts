import { beforeEach, describe, expect, test, vi } from 'vitest';
import {
  validateChannelArchive,
  validateChatAck,
  validateChatMessage,
  validateChatTyping,
  validateChatUnread,
  validateNotificationCount,
  validateNotificationNew,
  validatePresenceList,
  validatePresenceUpdate,
  validateStatsUpdate,
} from './validation.ts';

vi.mock('../util/logger.ts', () => ({
  logger: {
    warn: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
  },
}));

import { logger } from '../util/logger.ts';

beforeEach(() => {
  vi.mocked(logger.warn).mockClear();
});

const validMessage = {
  id: 1,
  sender_id: 42,
  sender_name: 'alice',
  content: 'hello',
  created_at: '2026-04-19T10:00:00Z',
};

describe('validateChatMessage', () => {
  test('accepts sender display name and avatar as string or null, rejects other types (AC-77)', () => {
    expect(
      validateChatMessage({ channelId: 7, message: { ...validMessage, sender_display_name: 'Al', sender_avatar: null } }),
    ).not.toBeNull();
    expect(
      validateChatMessage({ channelId: 7, message: { ...validMessage, sender_display_name: 5 } }),
    ).toBeNull();
  });

  test('accepts well-formed payload', () => {
    const result = validateChatMessage({ channelId: 7, message: validMessage });
    expect(result).toEqual({ channelId: 7, message: validMessage });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  test('rejects missing channelId', () => {
    expect(validateChatMessage({ message: validMessage })).toBeNull();
    expect(logger.warn).toHaveBeenCalledOnce();
  });

  test('rejects non-object message', () => {
    expect(validateChatMessage({ channelId: 1, message: 'not-an-object' })).toBeNull();
  });

  test('rejects message with missing sender_name', () => {
    const rest = { ...validMessage } as Partial<typeof validMessage>;
    delete rest.sender_name;
    expect(validateChatMessage({ channelId: 1, message: rest })).toBeNull();
  });

  test('rejects message with numeric content (type mismatch)', () => {
    expect(
      validateChatMessage({ channelId: 1, message: { ...validMessage, content: 123 } }),
    ).toBeNull();
  });

  test('treats NaN channelId as invalid (Number.isFinite guard)', () => {
    expect(validateChatMessage({ channelId: NaN, message: validMessage })).toBeNull();
  });

  test('accepts a well-formed attachment', () => {
    const att = { file_id: 5, filename: 'a.png', mime_type: 'image/png', size_bytes: 10 };
    const msg = { ...validMessage, attachment: att };
    const result = validateChatMessage({ channelId: 7, message: msg });
    expect(result).toEqual({ channelId: 7, message: msg });
  });

  test('rejects a present-but-malformed attachment', () => {
    const att = { filename: 'a.png', mime_type: 'image/png', size_bytes: 10 }; // missing file_id
    expect(
      validateChatMessage({ channelId: 7, message: { ...validMessage, attachment: att } }),
    ).toBeNull();
  });

  test('accepts a message with no attachment field (unchanged)', () => {
    const result = validateChatMessage({ channelId: 7, message: { ...validMessage } });
    expect(result).not.toBeNull();
  });
});

describe('validateChatAck', () => {
  test('accepts valid ack', () => {
    expect(validateChatAck({ channelId: 1, messageId: 99 })).toEqual({
      channelId: 1,
      messageId: 99,
    });
  });

  test('rejects string messageId', () => {
    expect(validateChatAck({ channelId: 1, messageId: '99' })).toBeNull();
  });
});

describe('validateChatTyping', () => {
  test('accepts valid typing event', () => {
    expect(validateChatTyping({ channelId: 1, userId: 2, username: 'bob' })).toEqual({
      channelId: 1,
      userId: 2,
      username: 'bob',
    });
  });

  test('rejects missing username', () => {
    expect(validateChatTyping({ channelId: 1, userId: 2 })).toBeNull();
  });
});

describe('validateNotificationNew', () => {
  const validNotification = {
    id: 1,
    user_id: 42,
    type: 'chat.message',
    title: 'New message',
    body: 'You have a new message',
    target_url: '/chat/1',
    is_read: false,
    created_at: '2026-04-19T10:00:00Z',
  };

  test('accepts valid notification', () => {
    const result = validateNotificationNew({ notification: validNotification });
    expect(result).not.toBeNull();
    expect(result!.notification.id).toBe(1);
  });

  test('rejects non-boolean is_read', () => {
    expect(
      validateNotificationNew({
        notification: { ...validNotification, is_read: 0 },
      }),
    ).toBeNull();
  });

  test('rejects missing target_url', () => {
    const rest = { ...validNotification } as Partial<typeof validNotification>;
    delete rest.target_url;
    expect(validateNotificationNew({ notification: rest })).toBeNull();
  });
});

describe('validateNotificationCount', () => {
  test('accepts number', () => {
    expect(validateNotificationCount({ unread_count: 3 })).toEqual({ unread_count: 3 });
  });

  test('rejects string', () => {
    expect(validateNotificationCount({ unread_count: '3' })).toBeNull();
  });
});

describe('validatePresenceList', () => {
  test('accepts empty array', () => {
    expect(validatePresenceList({ users: [] })).toEqual({ users: [] });
  });

  test('accepts multiple users', () => {
    const result = validatePresenceList({
      users: [
        { userId: 1, username: 'alice' },
        { userId: 2, username: 'bob' },
      ],
    });
    expect(result?.users).toHaveLength(2);
  });

  test('rejects if users is not an array', () => {
    expect(validatePresenceList({ users: 'nope' })).toBeNull();
  });

  test('rejects if any entry is malformed — whole payload fails', () => {
    expect(
      validatePresenceList({
        users: [
          { userId: 1, username: 'alice' },
          { userId: 'not-a-number', username: 'bob' },
        ],
      }),
    ).toBeNull();
  });
});

describe('validateChannelArchive', () => {
  test('accepts numeric channelId', () => {
    expect(validateChannelArchive({ channelId: 42 })).toEqual({ channelId: 42 });
  });

  test('rejects missing channelId', () => {
    expect(validateChannelArchive({})).toBeNull();
  });

  test('rejects string channelId', () => {
    expect(validateChannelArchive({ channelId: '42' })).toBeNull();
  });
});

describe('validatePresenceUpdate', () => {
  test('accepts online/offline status', () => {
    expect(
      validatePresenceUpdate({ userId: 1, username: 'alice', status: 'online' }),
    ).toEqual({ userId: 1, username: 'alice', status: 'online' });
  });

  test('rejects if status is missing', () => {
    expect(validatePresenceUpdate({ userId: 1, username: 'alice' })).toBeNull();
  });
});

describe('validateChatUnread', () => {
  test('parses string channel keys into a numeric map', () => {
    const r = validateChatUnread({ counts: { '3': 2, '10': 5 } });
    expect(r?.counts).toEqual(new Map([[3, 2], [10, 5]]));
  });

  test('treats counts:null as no unread channels', () => {
    expect(validateChatUnread({ counts: null })?.counts.size).toBe(0);
  });

  test('rejects a non-object counts', () => {
    expect(validateChatUnread({ counts: [1, 2] })).toBeNull();
    expect(logger.warn).toHaveBeenCalled();
  });

  test('rejects a non-numeric count or channel key', () => {
    expect(validateChatUnread({ counts: { '3': 'two' } })).toBeNull();
    expect(validateChatUnread({ counts: { abc: 1 } })).toBeNull();
  });
});

describe('validateStatsUpdate', () => {
  const stats = {
    cpu_percent: 12.5,
    memory_percent: 40,
    memory_used_bytes: 4e9,
    memory_total_bytes: 8e9,
    disk_percent: 55,
    disk_used_bytes: 1e11,
    disk_total_bytes: 2e11,
    active_connections: 3,
    ws_connections: 1,
    uptime_seconds: 3600,
    timestamp: '2026-12-05T12:00:00Z',
  };

  test('accepts a full snapshot and copies only known fields', () => {
    expect(validateStatsUpdate({ type: 'stats:update', stats: { ...stats, extra: 'x' } })).toEqual(stats);
  });

  test('rejects missing or mistyped fields', () => {
    expect(validateStatsUpdate({})).toBeNull();
    expect(validateStatsUpdate({ stats: { ...stats, cpu_percent: '12' } })).toBeNull();
    expect(validateStatsUpdate({ stats: { ...stats, timestamp: 5 } })).toBeNull();
    expect(validateStatsUpdate({ stats: [] })).toBeNull();
  });
});

