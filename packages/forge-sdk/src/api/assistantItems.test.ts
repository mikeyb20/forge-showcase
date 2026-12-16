import { describe, expect, test } from 'vitest';
import { assistantItems } from './assistantItems.ts';
import type { AssistantReply } from '../types/assistant.ts';

function reply(data: Record<string, unknown> | null): AssistantReply {
  return {
    status: 'done', skill: 's', tier: 'read', message: 'm',
    data: data as AssistantReply['data'], page: null, confirmToken: null, expiresIn: null,
    model: null, provider: null, fellBack: false,
  };
}

describe('assistantItems', () => {
  test('no data → no rows', () => {
    expect(assistantItems(reply(null))).toEqual([]);
    expect(assistantItems(reply({ kind: 'navigate' }))).toEqual([]);
  });

  test('events link to the calendar entry', () => {
    const items = assistantItems(reply({
      kind: 'events',
      events: { instances: [{ event_id: 4, title: 'Dentist', start_utc: '2026-11-27T14:30:00Z', all_day: false }] },
    }));
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ title: 'Dentist', route: '/calendar/4' });
    expect(items[0]!.subtitle).toBeTruthy();
  });

  test('notes, files and created items', () => {
    expect(assistantItems(reply({ kind: 'notes', notes: { notes: [{ id: 2, title: 'Taxes' }] } })))
      .toEqual([{ title: 'Taxes', route: '/notes/2' }]);
    expect(assistantItems(reply({ kind: 'files', files: { files: [{ id: 1, filename: 'a.mp3' }] } }))[0])
      .toMatchObject({ title: 'a.mp3', route: '/files' });
    expect(assistantItems(reply({ kind: 'note_created', note: { id: 9, title: 'groceries' } })))
      .toEqual([{ title: 'groceries', subtitle: 'New note', route: '/notes/9' }]);
    expect(assistantItems(reply({
      kind: 'event_created', event: { id: 3, title: 'Call mom', start_local: '2026-11-23T15:00:00' },
    }))).toEqual([{ title: 'Call mom', subtitle: '2026-11-23 15:00', route: '/calendar/3' }]);
  });

  test('search flattens sections in a fixed order', () => {
    const items = assistantItems(reply({
      kind: 'search',
      results: {
        users: [{ id: 1, username: 'sam', display_name: 'Sam' }],
        notes: [{ id: 2, title: 'Tax 2026' }],
        messages: [{ id: 3, content: 'taxes due', channel_id: 7, sender_username: 'sam' }],
      },
    }));
    expect(items.map((i) => i.route)).toEqual(['/notes/2', '/chat/7', '/u/sam']);
  });

  test('notifications only follow in-app target urls', () => {
    const items = assistantItems(reply({
      kind: 'notifications',
      notifications: { notifications: [
        { id: 1, title: 'A', target_url: '/chat/2' },
        { id: 2, title: 'B', target_url: 'https://evil.example' },
        { id: 3, title: 'C', target_url: '//evil.example' },
      ] },
    }));
    expect(items.map((i) => i.route)).toEqual(['/chat/2', undefined, undefined]);
  });

  test('help lists one plain line per group; older servers\' skills still work', () => {
    const items = assistantItems(reply({
      kind: 'help',
      groups: [
        { group: 'music', summary: 'Music: play, pause, skip and find songs' },
        { group: 'todos', summary: 'To-dos: see your list, add items, tick them off' },
        { group: 'x', summary: '' },
      ],
      skills: [{ skill: 'list_events', description: 'Dates as YYYY-MM-DD' }],
    }));
    expect(items).toEqual([
      { title: 'Music: play, pause, skip and find songs' },
      { title: 'To-dos: see your list, add items, tick them off' },
    ]);
    expect(items.some((i) => /YYYY|under 500 words/.test(i.title))).toBe(false);
    expect(assistantItems(reply({ kind: 'help', skills: [{ skill: 'x', description: 'Do x' }] })))
      .toEqual([{ title: 'Do x' }]);
  });

  test('lists cap at 8', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ id: i, title: `n${i}` }));
    expect(assistantItems(reply({ kind: 'notes', notes: { notes: many } }))).toHaveLength(8);
  });

  test('survives junk shapes', () => {
    expect(assistantItems(reply({ kind: 'events', events: 'nope' }))).toEqual([]);
    expect(assistantItems(reply({ kind: 'search', results: { notes: [null, 3] } })))
      .toEqual([{ title: 'Untitled note', subtitle: 'Note', route: undefined },
                { title: 'Untitled note', subtitle: 'Note', route: undefined }]);
  });
});
