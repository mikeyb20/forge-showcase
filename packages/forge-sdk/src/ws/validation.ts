import type { Notification } from '../types/notification.ts';
import type { SystemStats } from '../types/dashboard.ts';
import { logger } from '../util/logger.ts';

function isString(v: unknown): v is string {
  return typeof v === 'string';
}

function isNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isOptionalString(v: unknown): boolean {
  return v === undefined || v === null || typeof v === 'string';
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export interface RawWsMessage extends Record<string, unknown> {
  id: number;
  sender_id: number;
  sender_name: string;
  sender_display_name?: string | null;
  sender_avatar?: string | null;
  content: string;
  created_at: string;
  edited_at?: string | null;
  attachment?: {
    file_id: number;
    filename: string;
    mime_type: string;
    size_bytes: number;
  } | null;
}

export interface OnlineUser {
  userId: number;
  username: string;
}

export function validateChatMessage(
  data: Record<string, unknown>,
): { channelId: number; message: RawWsMessage } | null {
  if (!isNumber(data.channelId) || !isRecord(data.message)) {
    logger.warn('ws', 'Invalid chat:message payload', { data });
    return null;
  }
  const msg = data.message;
  if (
    !isNumber(msg.id) ||
    !isNumber(msg.sender_id) ||
    !isString(msg.sender_name) ||
    !isOptionalString(msg.sender_display_name) ||
    !isOptionalString(msg.sender_avatar) ||
    !isString(msg.content) ||
    !isString(msg.created_at)
  ) {
    logger.warn('ws', 'Invalid chat:message.message shape', { data });
    return null;
  }
  // Optional attachment: reject only if present-but-malformed (absent/null is fine).
  if (msg.attachment !== undefined && msg.attachment !== null) {
    const a = msg.attachment;
    if (
      !isRecord(a) ||
      !isNumber(a.file_id) ||
      !isString(a.filename) ||
      !isString(a.mime_type) ||
      !isNumber(a.size_bytes)
    ) {
      logger.warn('ws', 'Invalid chat:message attachment shape', { data });
      return null;
    }
  }
  return { channelId: data.channelId, message: msg as RawWsMessage };
}

export function validateChatAck(
  data: Record<string, unknown>,
): { channelId: number; messageId: number } | null {
  if (!isNumber(data.channelId) || !isNumber(data.messageId)) {
    logger.warn('ws', 'Invalid chat:ack payload', { data });
    return null;
  }
  return { channelId: data.channelId, messageId: data.messageId };
}

export function validateChatTyping(
  data: Record<string, unknown>,
): { channelId: number; userId: number; username: string } | null {
  if (!isNumber(data.channelId) || !isNumber(data.userId) || !isString(data.username)) {
    logger.warn('ws', 'Invalid chat:typing payload', { data });
    return null;
  }
  return {
    channelId: data.channelId,
    userId: data.userId,
    username: data.username,
  };
}

export function validateNotificationNew(
  data: Record<string, unknown>,
): { notification: Notification } | null {
  if (!isRecord(data.notification)) {
    logger.warn('ws', 'Invalid notification:new payload', { data });
    return null;
  }
  const n = data.notification;
  if (
    !isNumber(n.id) ||
    !isNumber(n.user_id) ||
    !isString(n.type) ||
    !isString(n.title) ||
    !isString(n.body) ||
    !isString(n.target_url) ||
    typeof n.is_read !== 'boolean' ||
    !isString(n.created_at)
  ) {
    logger.warn('ws', 'Invalid notification:new.notification shape', { data });
    return null;
  }
  return {
    notification: {
      id: n.id,
      user_id: n.user_id,
      type: n.type,
      title: n.title,
      body: n.body,
      target_url: n.target_url,
      is_read: n.is_read,
      created_at: n.created_at,
    },
  };
}

export function validateNotificationCount(
  data: Record<string, unknown>,
): { unread_count: number } | null {
  if (!isNumber(data.unread_count)) {
    logger.warn('ws', 'Invalid notification:count payload', { data });
    return null;
  }
  return { unread_count: data.unread_count };
}

/**
 * chat:unread snapshot sent on connect: `counts` maps channel id (as a string
 * key) to unread count. The server sends `counts: null` when nothing is unread.
 */
export function validateChatUnread(
  data: Record<string, unknown>,
): { counts: Map<number, number> } | null {
  const raw = data.counts ?? {};
  if (!isRecord(raw)) {
    logger.warn('ws', 'Invalid chat:unread payload', { data });
    return null;
  }
  const counts = new Map<number, number>();
  for (const [key, value] of Object.entries(raw)) {
    const channelId = Number(key);
    if (!Number.isInteger(channelId) || !isNumber(value)) {
      logger.warn('ws', 'Invalid chat:unread entry', { key, value });
      return null;
    }
    counts.set(channelId, value);
  }
  return { counts };
}

export function validatePresenceList(
  data: Record<string, unknown>,
): { users: OnlineUser[] } | null {
  if (!Array.isArray(data.users)) {
    logger.warn('ws', 'Invalid presence:list payload', { data });
    return null;
  }
  const users: OnlineUser[] = [];
  for (const u of data.users) {
    if (!isRecord(u) || !isNumber(u.userId) || !isString(u.username)) {
      logger.warn('ws', 'Invalid presence:list user entry', { entry: u });
      return null;
    }
    users.push({ userId: u.userId, username: u.username });
  }
  return { users };
}

export function validateChannelArchive(
  data: Record<string, unknown>,
): { channelId: number } | null {
  if (!isNumber(data.channelId)) {
    logger.warn('ws', 'Invalid chat:channel:archive payload', { data });
    return null;
  }
  return { channelId: data.channelId };
}

export function validatePresenceUpdate(
  data: Record<string, unknown>,
): { userId: number; username: string; status: string } | null {
  if (!isNumber(data.userId) || !isString(data.username) || !isString(data.status)) {
    logger.warn('ws', 'Invalid presence:update payload', { data });
    return null;
  }
  return {
    userId: data.userId,
    username: data.username,
    status: data.status,
  };
}

const STATS_NUMBER_FIELDS = [
  'cpu_percent',
  'memory_percent',
  'memory_used_bytes',
  'memory_total_bytes',
  'disk_percent',
  'disk_used_bytes',
  'disk_total_bytes',
  'active_connections',
  'ws_connections',
  'uptime_seconds',
] as const;

/** stats:update push: `{stats: SystemStats}` from the server's stats ticker. */
export function validateStatsUpdate(data: Record<string, unknown>): SystemStats | null {
  const s = data.stats;
  if (!isRecord(s) || !isString(s.timestamp) || !STATS_NUMBER_FIELDS.every((k) => isNumber(s[k]))) {
    logger.warn('ws', 'Invalid stats:update payload', { data });
    return null;
  }
  const n = (k: (typeof STATS_NUMBER_FIELDS)[number]) => s[k] as number;
  return {
    cpu_percent: n('cpu_percent'),
    memory_percent: n('memory_percent'),
    memory_used_bytes: n('memory_used_bytes'),
    memory_total_bytes: n('memory_total_bytes'),
    disk_percent: n('disk_percent'),
    disk_used_bytes: n('disk_used_bytes'),
    disk_total_bytes: n('disk_total_bytes'),
    active_connections: n('active_connections'),
    ws_connections: n('ws_connections'),
    uptime_seconds: n('uptime_seconds'),
    timestamp: s.timestamp,
  };
}
