import { describe, expect, it } from 'vitest';
import type { Message } from '../types/chat';
import {
  AVATAR_COLORS,
  AVATAR_TEXT_COLOR,
  avatarColor,
  avatarInitial,
  chatDayLabel,
  chatTimeLabel,
  groupMessages,
  senderLabel,
  type ChatRow,
} from './chatGrouping';
import { hexToRgb } from './color';

const TZ = 'America/Toronto';
const NOW = new Date('2026-12-08T14:00:00Z'); // 09:00 Toronto, Tuesday Dec 8

let nextId = 1;
function msg(senderId: number, iso: string, extra: Partial<Message> = {}): Message {
  return {
    id: nextId++,
    channelId: 1,
    senderId,
    senderName: `user${senderId}`,
    content: 'hi',
    createdAt: iso,
    editedAt: null,
    ...extra,
  };
}

function shape(rows: ChatRow[]): string[] {
  return rows.map((r) =>
    r.kind === 'group' ? `g${r.senderId}${r.isOwn ? '*' : ''}x${r.messages.length}` : `${r.kind}:${r.label}`,
  );
}

describe('groupMessages (AC-72, AC-75, AC-76, AC-78)', () => {
  it('AC-72: same sender under 5 minutes apart forms one group', () => {
    const rows = groupMessages(
      [msg(2, '2026-12-08T13:00:00Z'), msg(2, '2026-12-08T13:04:59Z'), msg(2, '2026-12-08T13:09:00Z')],
      1,
      TZ,
      NOW,
    );
    expect(shape(rows)).toEqual(['day:Today', 'g2x3']);
  });

  it('AC-72: exactly 5 minutes apart starts a new group', () => {
    const rows = groupMessages([msg(2, '2026-12-08T13:00:00Z'), msg(2, '2026-12-08T13:05:00Z')], 1, TZ, NOW);
    expect(shape(rows)).toEqual(['day:Today', 'g2x1', 'g2x1']);
  });

  it('AC-72: a different sender starts a new group; own groups are marked (AC-74)', () => {
    const rows = groupMessages(
      [msg(2, '2026-12-08T13:00:00Z'), msg(1, '2026-12-08T13:01:00Z'), msg(1, '2026-12-08T13:02:00Z'), msg(3, '2026-12-08T13:03:00Z')],
      1,
      TZ,
      NOW,
    );
    expect(shape(rows)).toEqual(['day:Today', 'g2x1', 'g1*x2', 'g3x1']);
  });

  it('AC-75: a local day change adds a day line and breaks the group, even under 5 minutes', () => {
    // 23:58 and 00:01 Toronto on Dec 6/7.
    const rows = groupMessages([msg(2, '2026-12-07T04:58:00Z'), msg(2, '2026-12-07T05:01:00Z')], 1, TZ, NOW);
    expect(shape(rows)).toEqual(['day:Sunday, December 6', 'g2x1', 'day:Yesterday', 'g2x1']);
  });

  it('AC-75: the day is the local day in the given time zone, not UTC', () => {
    // 03:00 UTC Dec 8 is 22:00 Dec 7 in Toronto.
    const rows = groupMessages([msg(2, '2026-12-08T03:00:00Z')], 1, TZ, NOW);
    expect(shape(rows)).toEqual(['day:Yesterday', 'g2x1']);
  });

  it('AC-76: a gap of 60 minutes or more inside a day adds a time line', () => {
    const rows = groupMessages(
      [msg(2, '2026-12-08T12:00:00Z'), msg(2, '2026-12-08T13:00:00Z'), msg(2, '2026-12-08T13:59:59Z')],
      1,
      TZ,
      NOW,
    );
    expect(shape(rows)).toEqual(['day:Today', 'g2x1', 'time:8:00 AM', 'g2x1', 'g2x1']);
  });

  it('AC-76: under 60 minutes adds no time line', () => {
    const rows = groupMessages([msg(2, '2026-12-08T12:00:00Z'), msg(3, '2026-12-08T12:59:00Z')], 1, TZ, NOW);
    expect(shape(rows)).toEqual(['day:Today', 'g2x1', 'g3x1']);
  });

  it('keys are stable and unique, pending messages keyed by tempId', () => {
    const rows = groupMessages(
      [msg(1, '2026-12-08T13:00:00Z', { id: -1, tempId: 'abc', isPending: true })],
      1,
      TZ,
      NOW,
    );
    expect(rows.map((r) => r.key)).toEqual(['day-2026-12-08', 'group-abc']);
  });

  it('empty list gives no rows; no user marks nothing as own', () => {
    expect(groupMessages([], 1, TZ, NOW)).toEqual([]);
    const rows = groupMessages([msg(1, '2026-12-08T13:00:00Z')], null, TZ, NOW);
    expect(shape(rows)).toEqual(['day:Today', 'g1x1']);
  });
});

describe('labels', () => {
  it('day label adds the year only for another year', () => {
    expect(chatDayLabel(new Date('2025-12-01T17:00:00Z'), TZ, NOW)).toBe('Monday, December 1, 2025');
    expect(chatDayLabel(new Date('2026-11-30T17:00:00Z'), TZ, NOW)).toBe('Monday, November 30');
  });

  it('time label is local 12-hour time', () => {
    expect(chatTimeLabel(new Date('2026-12-08T13:41:00Z'), TZ)).toBe('8:41 AM');
  });

  it('senderLabel prefers the display name; avatarInitial upper-cases or falls back', () => {
    expect(senderLabel({ senderName: 'alice', senderDisplayName: 'Alice B' })).toBe('Alice B');
    expect(senderLabel({ senderName: 'alice', senderDisplayName: '  ' })).toBe('alice');
    expect(senderLabel({ senderName: 'alice' })).toBe('alice');
    expect(avatarInitial('alice')).toBe('A');
    expect(avatarInitial('')).toBe('?');
  });
});

function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

describe('avatarColor (AC-73)', () => {
  it('has 8 colours, each at least 4.5:1 with the dark initial', () => {
    expect(AVATAR_COLORS).toHaveLength(8);
    for (const c of AVATAR_COLORS) {
      const [hi, lo] = [luminance(c), luminance(AVATAR_TEXT_COLOR)].sort((a, b) => b - a) as [number, number];
      expect((hi + 0.05) / (lo + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('is fixed per user and spreads users over the list', () => {
    expect(avatarColor(42)).toBe(avatarColor(42));
    expect(new Set([1, 2, 3, 4, 5, 6, 7, 8].map(avatarColor)).size).toBe(8);
    expect(AVATAR_COLORS).toContain(avatarColor(-3));
  });
});
