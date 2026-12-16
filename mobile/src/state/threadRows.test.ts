import { describe, expect, it } from 'vitest';
import type { Message } from '@forge/sdk';
import { threadRows } from './threadRows.ts';

const TZ = 'America/Toronto';
const NOW = new Date('2026-12-08T17:00:00Z');
let id = 1;
const m = (senderId: number, iso: string): Message => ({
  id: id++,
  channelId: 1,
  senderId,
  senderName: `u${senderId}`,
  content: 'x',
  createdAt: iso,
  editedAt: null,
});

// M-18: the phone uses the SDK grouping (AC-72 to AC-76) and only reverses it for the
// inverted list.
describe('threadRows', () => {
  it('reverses rows for the inverted list, keeping bubbles oldest first in a group', () => {
    const a = m(2, '2026-12-07T15:00:00Z');
    const b = m(2, '2026-12-07T15:01:00Z');
    const c = m(1, '2026-12-08T14:00:00Z');
    const d = m(2, '2026-12-08T15:30:00Z');
    const rows = threadRows([a, b, c, d], 1, TZ, NOW);
    expect(rows.map((r) => (r.kind === 'group' ? `g${r.senderId}${r.isOwn ? '*' : ''}` : r.label))).toEqual([
      'g2',
      '10:30 AM',
      'g1*',
      'Today',
      'g2',
      'Yesterday',
    ]);
    const first = rows[rows.length - 2]!;
    expect(first.kind === 'group' && first.messages.map((x) => x.id)).toEqual([a.id, b.id]);
  });

  it('empty thread gives no rows', () => {
    expect(threadRows([], 1, TZ, NOW)).toEqual([]);
  });
});
