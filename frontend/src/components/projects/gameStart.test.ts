import { beforeEach, describe, expect, test, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
// The start page's script (plain JS in public/, served at /games/_forge/start.js).
import { copyIndexedDb, prepareGameSaves, runStartPage } from '../../../public/games-start.js';

// IDBFS keeps one store, FILE_DATA, keyed by path (out-of-line keys), with a timestamp index.
async function writeSaves(idb: IDBFactory, db: string, files: Record<string, string>): Promise<void> {
  const conn = await new Promise<IDBDatabase>((resolve, reject) => {
    const r = idb.open(db, 21);
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains('FILE_DATA')) {
        r.result.createObjectStore('FILE_DATA').createIndex('timestamp', 'timestamp', { unique: false });
      }
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  const tx = conn.transaction('FILE_DATA', 'readwrite');
  for (const [path, text] of Object.entries(files)) {
    tx.objectStore('FILE_DATA').put({ timestamp: new Date(0), mode: 33206, contents: new TextEncoder().encode(text) }, path);
  }
  await new Promise((r) => { tx.oncomplete = r; });
  conn.close();
}

async function readSaves(idb: IDBFactory, db: string): Promise<Record<string, string> | null> {
  const dbs = await idb.databases();
  if (!dbs.some((d) => d.name === db)) return null;
  const conn = await new Promise<IDBDatabase>((resolve, reject) => {
    const r = idb.open(db);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  const tx = conn.transaction('FILE_DATA', 'readonly');
  const store = tx.objectStore('FILE_DATA');
  const keys = await new Promise<IDBValidKey[]>((r) => { const q = store.getAllKeys(); q.onsuccess = () => r(q.result); });
  const vals = await new Promise<{ contents: Uint8Array }[]>((r) => { const q = store.getAll(); q.onsuccess = () => r(q.result); });
  expect(store.indexNames.contains('timestamp')).toBe(true);
  conn.close();
  return Object.fromEntries(keys.map((k, i) => [String(k), new TextDecoder().decode(vals[i]!.contents)]));
}

function build(commit: string, builtAt: string) {
  return { commit, builtAt };
}

const NAME = 'forge-7-arcane-bastion';
const MAIN = `/${NAME}`;
let idb: IDBFactory;

beforeEach(() => {
  idb = new IDBFactory();
  localStorage.clear();
});

describe('copyIndexedDb', () => {
  test('copies stores, indexes and rows, replacing the target', async () => {
    await writeSaves(idb, 'a', { '/a/records.json': 'one' });
    await writeSaves(idb, 'b', { '/a/old.json': 'gone' });
    expect(await copyIndexedDb('a', 'b', idb)).toBe(true);
    expect(await readSaves(idb, 'b')).toEqual({ '/a/records.json': 'one' });
  });

  test('a missing source changes nothing and creates nothing', async () => {
    expect(await copyIndexedDb('nope', 'b', idb)).toBe(false);
    expect((await idb.databases()).map((d) => d.name)).toEqual([]);
  });
});

describe('prepareGameSaves (fix item 80)', () => {
  const v1 = build('aaaaaaa1111', '2026-12-13T10:00:00Z');
  const v2 = build('bbbbbbb2222', '2026-12-14T10:00:00Z');

  test('first run only records the build', async () => {
    await writeSaves(idb, MAIN, { [`${MAIN}/save.json`]: 'v1 save' });
    expect(await prepareGameSaves(NAME, v1, { idb })).toEqual({ backedUpAs: null, restored: false });
    expect(await prepareGameSaves(NAME, v1, { idb })).toEqual({ backedUpAs: null, restored: false });
    expect(await readSaves(idb, `${MAIN}-bak-aaaaaaa`)).toBeNull();
  });

  test('a new build backs the saves up under the old build; a rollback puts them back', async () => {
    await writeSaves(idb, MAIN, { [`${MAIN}/save.json`]: 'v1 save' });
    await prepareGameSaves(NAME, v1, { idb });

    expect(await prepareGameSaves(NAME, v2, { idb })).toEqual({ backedUpAs: 'aaaaaaa', restored: false });
    expect(await readSaves(idb, `${MAIN}-bak-aaaaaaa`)).toEqual({ [`${MAIN}/save.json`]: 'v1 save' });

    // Played on v2 (maybe a new save format), then rolled back to v1.
    await writeSaves(idb, MAIN, { [`${MAIN}/save.json`]: 'v2 save' });
    expect(await prepareGameSaves(NAME, v1, { idb })).toEqual({ backedUpAs: 'bbbbbbb', restored: true });
    expect(await readSaves(idb, MAIN)).toEqual({ [`${MAIN}/save.json`]: 'v1 save' });
    expect(await readSaves(idb, `${MAIN}-bak-bbbbbbb`)).toEqual({ [`${MAIN}/save.json`]: 'v2 save' });
  });

  test('no saves yet: nothing to back up', async () => {
    await prepareGameSaves(NAME, v1, { idb });
    expect(await prepareGameSaves(NAME, v2, { idb })).toEqual({ backedUpAs: null, restored: false });
  });
});

describe('runStartPage (audit S-03)', () => {
  function page(attrs: Record<string, string>) {
    const doc = document.implementation.createHTMLDocument('start');
    for (const [k, v] of Object.entries(attrs)) doc.documentElement.dataset[k] = v;
    const posted: unknown[] = [];
    const replace = vi.fn();
    const parent = { postMessage: (m: unknown) => posted.push(m) };
    const win = { parent, location: { replace } } as unknown as Window;
    return { doc, win, posted, replace };
  }
  const next = '/games/arcane_bastion/b/aaaaaaa1111/index.html?data=forge-7-arcane-bastion';

  test('records the build, tells the play page, then opens the build', async () => {
    vi.stubGlobal('indexedDB', idb);
    const p = page({ next, data: NAME, commit: 'aaaaaaa1111', built: '2026-12-13T10:00:00Z' });
    await runStartPage(p.doc, p.win);
    vi.unstubAllGlobals();
    expect(p.posted).toEqual([{ type: 'forge-game-saves', backedUpAs: null, restored: false, error: null }]);
    expect(p.replace).toHaveBeenCalledWith(next);
    expect(JSON.parse(localStorage.getItem(`forge-game-last:${NAME}`)!)).toEqual({
      commit: 'aaaaaaa1111', builtAt: '2026-12-13T10:00:00Z',
    });
  });

  test('never opens anything but a game build on this origin', async () => {
    for (const bad of ['https://evil.example/x', '//evil.example/games/a/b/aa/index.html?data=x',
      '/api/v1/users/me', '/games/a/b/aa/index.html?data=x&y=1', 'javascript:alert(1)']) {
      const p = page({ next: bad, data: NAME, commit: 'aa', built: '' });
      await runStartPage(p.doc, p.win);
      expect(p.replace).not.toHaveBeenCalled();
    }
  });
});
