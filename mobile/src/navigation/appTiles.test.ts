import { describe, expect, it } from 'vitest';
import glyphMap from '@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/Ionicons.json';
import { APP_TILES, appTileBadgeCount } from './appTiles.ts';

describe('APP_TILES', () => {
  it('lists the tiles in display order', () => {
    expect(APP_TILES.map((t) => t.label)).toEqual([
      'Inbox',
      'Notes',
      'Photos',
      'Calendar',
      'Projects',
      'Assistant',
      'Notifications',
      'Calculator',
      'To-dos',
      'Settings',
      'Library',
    ]);
  });

  it('points each tile at its destination', () => {
    const byId = Object.fromEntries(APP_TILES.map((t) => [t.id, t.target]));
    expect(byId).toEqual({
      inbox: { kind: 'inbox' },
      notes: { kind: 'tab', tab: 'Notes' },
      photos: { kind: 'tab', tab: 'Photos' },
      calendar: { kind: 'tab', tab: 'Calendar' },
      projects: { kind: 'tab', tab: 'Projects' },
      assistant: { kind: 'more', screen: 'Assistant' },
      notifications: { kind: 'more', screen: 'Notifications' },
      calculator: { kind: 'more', screen: 'Calculator' },
      todos: { kind: 'more', screen: 'Todos' },
      settings: { kind: 'more', screen: 'MoreMenu' },
      library: { kind: 'more', screen: 'Library' },
    });
  });

  it('has unique ids and one-word labels', () => {
    expect(new Set(APP_TILES.map((t) => t.id)).size).toBe(APP_TILES.length);
    for (const t of APP_TILES) expect(t.label).toMatch(/^\S+$/);
  });

  it('uses icons present in the installed Ionicons glyph map', () => {
    for (const t of APP_TILES) expect(glyphMap).toHaveProperty(t.icon);
  });
});

describe('appTileBadgeCount', () => {
  it('badges only the Notifications and Inbox tiles, each with its own count', () => {
    const counts = { notifications: 3, inbox: 2 };
    const badged = APP_TILES.filter((t) => appTileBadgeCount(t, counts) > 0).map((t) => [t.id, appTileBadgeCount(t, counts)]);
    expect(badged).toEqual([
      ['inbox', 2],
      ['notifications', 3],
    ]);
  });

  it('AC-51: one Inbox entry and one Notes entry, no second notes list', () => {
    expect(APP_TILES.filter((t) => t.id === 'inbox')).toHaveLength(1);
    expect(APP_TILES.filter((t) => t.target.kind === 'tab' && t.target.tab === 'Notes')).toHaveLength(1);
  });
});
