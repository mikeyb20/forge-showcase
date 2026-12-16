import { describe, expect, test } from 'vitest';
import {
  DEFAULT_NAV_MENU,
  NAV_PATHS,
  addNavFolder,
  deleteNavFolder,
  moveNavFolder,
  moveNavItem,
  navFolderOf,
  normalizeNavMenu,
  renameNavFolder,
} from './navMenu.ts';
import type { NavMenu } from './navMenu.ts';

const allItems = (m: NavMenu) => m.folders.flatMap((f) => f.items);

describe('fix 59: nav menu model', () => {
  test('the default groups every page once: Today, Media, Tools', () => {
    expect(DEFAULT_NAV_MENU.folders.map((f) => f.name)).toEqual(['Today', 'Media', 'Tools']);
    expect([...allItems(DEFAULT_NAV_MENU)].sort()).toEqual([...NAV_PATHS].sort());
  });

  test('normalize: unusable values give the default', () => {
    for (const bad of [null, undefined, 1, {}, { folders: [] }, { folders: [{ id: 'X', name: 'a', items: [] }] }]) {
      expect(normalizeNavMenu(bad)).toEqual(DEFAULT_NAV_MENU);
    }
  });

  test('normalize: drops unknown paths and repeats, adds missing pages to the last folder', () => {
    const m = normalizeNavMenu({
      folders: [
        { id: 'a', name: ' A ', items: ['/notes', '/notes', '/gone', '/'] },
        { id: 'b', name: 'B', items: [] },
      ],
    });
    expect(m.folders[0]).toEqual({ id: 'a', name: 'A', items: ['/notes', '/'] });
    expect(m.folders[1]!.items[0]).toBe('/calendar');
    expect(allItems(m)).toHaveLength(NAV_PATHS.length);
    expect(new Set(allItems(m)).size).toBe(NAV_PATHS.length);
  });

  test('add, rename and delete folders; deleting keeps its pages', () => {
    const added = addNavFolder(DEFAULT_NAV_MENU, ' My stuff ')!;
    expect(added.folders.at(-1)).toEqual({ id: 'my-stuff', name: 'My stuff', items: [] });
    expect(addNavFolder(added, 'My stuff')!.folders.at(-1)!.id).toBe('my-stuff-2');
    expect(addNavFolder(added, '   ')).toBeNull();

    const renamed = renameNavFolder(added, 'today', 'Daily');
    expect(renamed.folders[0]!.name).toBe('Daily');
    expect(renameNavFolder(added, 'today', ' ')).toBe(added);

    const gone = deleteNavFolder(DEFAULT_NAV_MENU, 'media')!;
    expect(gone.folders.map((f) => f.id)).toEqual(['today', 'tools']);
    expect(gone.folders[0]!.items.slice(-4)).toEqual(['/files', '/photos', '/music', '/library']);
    const firstGone = deleteNavFolder(DEFAULT_NAV_MENU, 'today')!;
    expect(firstGone.folders[0]!.items.slice(-4)).toEqual(['/', '/notes', '/calendar', '/assistant']);
    expect(deleteNavFolder({ folders: [DEFAULT_NAV_MENU.folders[0]!] }, 'today')).toBeNull();
  });

  test('a folder count cap of 20', () => {
    let m: NavMenu | null = DEFAULT_NAV_MENU;
    for (let i = 0; i < 17; i++) m = addNavFolder(m!, `F${i}`);
    expect(m!.folders).toHaveLength(20);
    expect(addNavFolder(m!, 'one more')).toBeNull();
  });

  test('move a page between folders and within one', () => {
    const m = moveNavItem(DEFAULT_NAV_MENU, '/chat', 'today', 1);
    expect(m.folders[0]!.items).toEqual(['/', '/chat', '/notes', '/calendar', '/assistant']);
    expect(navFolderOf(m, '/chat')!.id).toBe('today');
    expect(m.folders[2]!.items).not.toContain('/chat');
    const within = moveNavItem(DEFAULT_NAV_MENU, '/', 'today', 99);
    expect(within.folders[0]!.items).toEqual(['/notes', '/calendar', '/assistant', '/']);
    expect(moveNavItem(DEFAULT_NAV_MENU, '/', 'nope', 0)).toBe(DEFAULT_NAV_MENU);
  });

  test('move a folder', () => {
    expect(moveNavFolder(DEFAULT_NAV_MENU, 'tools', 0).folders.map((f) => f.id)).toEqual(['tools', 'today', 'media']);
  });

  test('the default is never changed by the helpers', () => {
    const before = JSON.stringify(DEFAULT_NAV_MENU);
    moveNavItem(DEFAULT_NAV_MENU, '/chat', 'today', 0);
    deleteNavFolder(DEFAULT_NAV_MENU, 'media');
    addNavFolder(DEFAULT_NAV_MENU, 'x');
    expect(JSON.stringify(DEFAULT_NAV_MENU)).toBe(before);
  });
});
