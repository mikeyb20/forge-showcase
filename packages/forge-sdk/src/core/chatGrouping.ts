import type { Message } from '../types/chat';

/**
 * F-20 chat layout rules (D-39), shared by web and phone.
 *
 * - A group is a run of messages from one sender, each less than 5 minutes after the one
 *   before, on the same local day (AC-72).
 * - A day line separates messages on different local days: "Today", "Yesterday" or
 *   "Monday, December 7" (AC-75).
 * - A time line shows before a message that comes 60 minutes or more after the previous one
 *   on the same day (AC-76). A day or time line always starts a new group.
 */

export const CHAT_GROUP_GAP_MS = 5 * 60 * 1000;
export const CHAT_TIME_LINE_GAP_MS = 60 * 60 * 1000;

export type ChatRow =
  | { kind: 'day'; key: string; label: string }
  | { kind: 'time'; key: string; label: string }
  | {
      kind: 'group';
      key: string;
      senderId: number;
      isOwn: boolean;
      messages: Message[];
    };

function messageKey(m: Message): string {
  return m.tempId ?? String(m.id);
}

/** YYYY-MM-DD of `date` in `timeZone`. */
export function chatDayKey(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

/** Days between two YYYY-MM-DD keys (b - a), DST-proof (calendar arithmetic in UTC). */
function dayDiff(a: string, b: string): number {
  const [ay, am, ad] = a.split('-').map(Number) as [number, number, number];
  const [by, bm, bd] = b.split('-').map(Number) as [number, number, number];
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000);
}

/** "Today", "Yesterday", or "Monday, December 7" (year added when not this year). */
export function chatDayLabel(date: Date, timeZone: string, now: Date = new Date()): string {
  const day = chatDayKey(date, timeZone);
  const today = chatDayKey(now, timeZone);
  const diff = dayDiff(day, today);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  const sameYear = day.slice(0, 4) === today.slice(0, 4);
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(date);
}

/** "8:41 AM" in `timeZone`. Used for time lines and the exact time on hover or tap. */
export function chatTimeLabel(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

/**
 * Lays out `messages` (oldest first) into day lines, time lines and sender groups.
 * `myUserId` marks own groups (right side, AC-74). The phone's inverted list reverses the
 * result; it does not re-group.
 */
export function groupMessages(
  messages: readonly Message[],
  myUserId: number | null | undefined,
  timeZone: string,
  now: Date = new Date(),
): ChatRow[] {
  const rows: ChatRow[] = [];
  let current: Extract<ChatRow, { kind: 'group' }> | null = null;
  let prevTime = 0;
  let prevDay: string | null = null;

  for (const m of messages) {
    const at = new Date(m.createdAt);
    const time = at.getTime();
    const day = chatDayKey(at, timeZone);
    const key = messageKey(m);

    if (day !== prevDay) {
      rows.push({ kind: 'day', key: `day-${day}`, label: chatDayLabel(at, timeZone, now) });
      current = null;
    } else if (time - prevTime >= CHAT_TIME_LINE_GAP_MS) {
      rows.push({ kind: 'time', key: `time-${key}`, label: chatTimeLabel(at, timeZone) });
      current = null;
    }

    if (current && current.senderId === m.senderId && time - prevTime < CHAT_GROUP_GAP_MS) {
      current.messages.push(m);
    } else {
      current = {
        kind: 'group',
        key: `group-${key}`,
        senderId: m.senderId,
        isOwn: myUserId != null && m.senderId === myUserId,
        messages: [m],
      };
      rows.push(current);
    }
    prevTime = time;
    prevDay = day;
  }
  return rows;
}

/**
 * Initial-avatar colours (AC-73): fixed per user, each at least 4.5:1 against
 * AVATAR_TEXT_COLOR so the initial reads in every theme. Brand-neutral by design: an avatar
 * marks a person, not a theme surface, so these are the one fixed colour set in chat.
 */
export const AVATAR_COLORS: readonly string[] = [
  '#8fb4e3',
  '#8fd1a8',
  '#e8a88f',
  '#cdb4ef',
  '#efd27f',
  '#86d3d3',
  '#f0a9c8',
  '#c5cc86',
];
export const AVATAR_TEXT_COLOR = '#111827';

/** The fixed colour for a user's initial avatar. */
export function avatarColor(userId: number): string {
  const n = AVATAR_COLORS.length;
  return AVATAR_COLORS[((Math.trunc(userId) % n) + n) % n]!;
}

/** The letter shown on an initial avatar. */
export function avatarInitial(name: string | null | undefined): string {
  const c = (name ?? '').trim()[0];
  return c ? c.toUpperCase() : '?';
}

/** The name to show for a sender: display name when set, else username. */
export function senderLabel(m: Pick<Message, 'senderName' | 'senderDisplayName'>): string {
  return m.senderDisplayName?.trim() || m.senderName;
}
