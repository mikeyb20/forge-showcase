// The left menu's folders (fix list 59). Saved per user on the server as the `nav_menu` UI
// preference (GET/PUT /api/v1/me/ui-prefs/nav_menu); the server applies the same rules as
// normalizeNavMenu, so the two never disagree about what a saved menu means.

export interface NavFolder {
  /** 1-40 of [a-z0-9-], unique in the menu. */
  id: string;
  /** 1-40 characters. */
  name: string;
  /** Menu page paths, in order. */
  items: string[];
}

export interface NavMenu {
  folders: NavFolder[];
}

/** The menu's pages in default order. Keep in step with UiPrefsService::navPaths on the server. */
export const NAV_PATHS: readonly string[] = [
  '/', '/notes', '/calendar', '/assistant',
  '/files', '/photos', '/music', '/library',
  '/projects', '/calculator', '/chat', '/activity',
];

export const NAV_MENU_LIMITS = { folders: 20, name: 40 } as const;

/** Today, Media, Tools (the layout review's grouping). */
export const DEFAULT_NAV_MENU: NavMenu = {
  folders: [
    { id: 'today', name: 'Today', items: ['/', '/notes', '/calendar', '/assistant'] },
    { id: 'media', name: 'Media', items: ['/files', '/photos', '/music', '/library'] },
    { id: 'tools', name: 'Tools', items: ['/projects', '/calculator', '/chat', '/activity'] },
  ],
};

export function defaultNavMenu(): NavMenu {
  return { folders: DEFAULT_NAV_MENU.folders.map((f) => ({ ...f, items: [...f.items] })) };
}

function isFolderLike(f: unknown): f is { id: unknown; name: unknown; items: unknown } {
  return typeof f === 'object' && f !== null;
}

/**
 * A menu every page appears in exactly once: unknown paths and repeats are dropped, pages left
 * out go to the end of the last folder (so a page added to Forge later still shows), names are
 * trimmed. Anything that isn't a usable menu gives the default.
 */
export function normalizeNavMenu(raw: unknown): NavMenu {
  const folders = (raw as { folders?: unknown } | null)?.folders;
  if (!Array.isArray(folders) || folders.length === 0) return defaultNavMenu();
  const known = new Set(NAV_PATHS);
  const placed = new Set<string>();
  const ids = new Set<string>();
  const out: NavFolder[] = [];
  for (const f of folders.slice(0, NAV_MENU_LIMITS.folders)) {
    if (!isFolderLike(f) || typeof f.id !== 'string' || typeof f.name !== 'string' || !Array.isArray(f.items)) {
      continue;
    }
    const name = f.name.trim().slice(0, NAV_MENU_LIMITS.name);
    if (!/^[a-z0-9-]{1,40}$/.test(f.id) || ids.has(f.id) || !name) continue;
    ids.add(f.id);
    const items: string[] = [];
    for (const p of f.items) {
      if (typeof p === 'string' && known.has(p) && !placed.has(p)) {
        placed.add(p);
        items.push(p);
      }
    }
    out.push({ id: f.id, name, items });
  }
  if (out.length === 0) return defaultNavMenu();
  const last = out[out.length - 1]!;
  for (const p of NAV_PATHS) if (!placed.has(p)) last.items.push(p);
  return { folders: out };
}

/** A folder id from its name, unique in `menu` ("My stuff" -> "my-stuff", then "my-stuff-2"). */
export function folderIdFor(menu: NavMenu, name: string): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || 'folder';
  const taken = new Set(menu.folders.map((f) => f.id));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const id = `${base}-${n}`;
    if (!taken.has(id)) return id;
  }
}

/** Adds an empty folder at the end. Null when the name is blank or the menu is full. */
export function addNavFolder(menu: NavMenu, name: string): NavMenu | null {
  const clean = name.trim().slice(0, NAV_MENU_LIMITS.name);
  if (!clean || menu.folders.length >= NAV_MENU_LIMITS.folders) return null;
  return { folders: [...menu.folders, { id: folderIdFor(menu, clean), name: clean, items: [] }] };
}

/** Renames a folder; a blank name changes nothing. */
export function renameNavFolder(menu: NavMenu, id: string, name: string): NavMenu {
  const clean = name.trim().slice(0, NAV_MENU_LIMITS.name);
  if (!clean) return menu;
  return { folders: menu.folders.map((f) => (f.id === id ? { ...f, name: clean } : f)) };
}

/**
 * Deletes a folder; its pages move to the end of the folder above it (or the next one when it
 * was first), so no page is ever lost. The last folder can't be deleted: null.
 */
export function deleteNavFolder(menu: NavMenu, id: string): NavMenu | null {
  const i = menu.folders.findIndex((f) => f.id === id);
  if (i < 0 || menu.folders.length <= 1) return null;
  const gone = menu.folders[i]!;
  const target = i > 0 ? i - 1 : 1;
  const folders = menu.folders.map((f, j) => (j === target ? { ...f, items: [...f.items, ...gone.items] } : f));
  folders.splice(i, 1);
  return { folders };
}

/** Moves a folder to `toIndex` among the folders. */
export function moveNavFolder(menu: NavMenu, id: string, toIndex: number): NavMenu {
  const from = menu.folders.findIndex((f) => f.id === id);
  if (from < 0) return menu;
  const folders = [...menu.folders];
  const [f] = folders.splice(from, 1);
  folders.splice(Math.max(0, Math.min(toIndex, folders.length)), 0, f!);
  return { folders };
}

/** Moves a page into folder `toFolderId` at `toIndex` (clamped), from wherever it is. */
export function moveNavItem(menu: NavMenu, path: string, toFolderId: string, toIndex: number): NavMenu {
  if (!menu.folders.some((f) => f.id === toFolderId)) return menu;
  const folders = menu.folders.map((f) => ({ ...f, items: f.items.filter((p) => p !== path) }));
  const dest = folders.find((f) => f.id === toFolderId)!;
  dest.items.splice(Math.max(0, Math.min(toIndex, dest.items.length)), 0, path);
  return { folders };
}

/** The folder a page is in, or undefined. */
export function navFolderOf(menu: NavMenu, path: string): NavFolder | undefined {
  return menu.folders.find((f) => f.items.includes(path));
}
