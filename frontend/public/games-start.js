// Game start page script (audit S-03). Forge serves it at /games/_forge/start.js, on the
// games origin when there is one (games_origin), so it runs where the game keeps its saves.
// The start page (GET /games/<slug>/start?ticket=...) has set the games pass cookie and put
// the build to open in data-* attributes on <html>. This script backs the saves up when the
// build changed (fix item 80), tells the play page what it did, then opens the build.
//
// Saves: a game keeps them in the browser (Emscripten IDBFS, one IndexedDB database named
// after its mount path, "/<data name>"). Before a build other than the last one this browser
// ran starts, the saves are copied to a backup named after the old build. Going back to an
// older build (a rollback) puts that build's backup back, so it finds its saves as they were;
// the newer build's saves stay in their own backup.
//
// Plain JavaScript (no build step), tested by src/components/projects/gameSaves.test.ts.

/** Message the play page gets from the start page: {type, backedUpAs, restored, error}. */
export const GAME_SAVES_MESSAGE_TYPE = 'forge-game-saves';

const saveDbName = (dataName) => `/${dataName}`;
const shortCommit = (commit) => commit.slice(0, 7);
const backupDbName = (dataName, commit) => `/${dataName}-bak-${shortCommit(commit)}`;

function isOlderBuild(a, b) {
  if (!a.builtAt || !b.builtAt) return false;
  const ta = Date.parse(a.builtAt);
  const tb = Date.parse(b.builtAt);
  return Number.isFinite(ta) && Number.isFinite(tb) && ta < tb;
}

function req(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('IndexedDB request failed'));
  });
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

/** Open a database only if it already exists; null otherwise (and nothing is created). */
function openExisting(idb, name) {
  return new Promise((resolve, reject) => {
    let created = false;
    const r = idb.open(name);
    r.onupgradeneeded = (ev) => {
      if (ev.oldVersion === 0) {
        created = true;
        r.transaction?.abort();
      }
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => {
      // The abort above turns into an error; it only means "no such database".
      if (created) resolve(null);
      else reject(r.error ?? new Error(`Could not open ${name}`));
    };
    r.onblocked = () => reject(new Error(`${name} is open in another tab`));
  });
}

async function readAll(db) {
  const names = Array.from(db.objectStoreNames);
  if (names.length === 0) return [];
  const tx = db.transaction(names, 'readonly');
  const out = [];
  for (const name of names) {
    const store = tx.objectStore(name);
    const indexes = Array.from(store.indexNames).map((n) => {
      const ix = store.index(n);
      return { name: n, keyPath: ix.keyPath, unique: ix.unique, multiEntry: ix.multiEntry };
    });
    const [keys, values] = await Promise.all([req(store.getAllKeys()), req(store.getAll())]);
    out.push({
      name,
      keyPath: store.keyPath,
      autoIncrement: store.autoIncrement,
      indexes,
      rows: keys.map((key, i) => ({ key, value: values[i] })),
    });
  }
  await done(tx);
  return out;
}

function deleteDb(idb, name) {
  return new Promise((resolve, reject) => {
    const r = idb.deleteDatabase(name);
    r.onsuccess = () => resolve();
    r.onerror = () => reject(r.error ?? new Error(`Could not delete ${name}`));
    r.onblocked = () => reject(new Error(`${name} is open in another tab`));
  });
}

/**
 * Copy database `src` to `dst` (stores, indexes and every row), replacing `dst`.
 * Returns false, changing nothing, when `src` does not exist.
 */
export async function copyIndexedDb(src, dst, idb = indexedDB) {
  const from = await openExisting(idb, src);
  if (!from) return false;
  const version = from.version;
  let stores;
  try {
    stores = await readAll(from);
  } finally {
    from.close();
  }
  await deleteDb(idb, dst);
  const to = await new Promise((resolve, reject) => {
    const r = idb.open(dst, version);
    r.onupgradeneeded = () => {
      for (const s of stores) {
        const store = r.result.createObjectStore(s.name, { keyPath: s.keyPath, autoIncrement: s.autoIncrement });
        for (const ix of s.indexes) {
          store.createIndex(ix.name, ix.keyPath, { unique: ix.unique, multiEntry: ix.multiEntry });
        }
      }
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error(`Could not open ${dst}`));
  });
  try {
    if (stores.length > 0) {
      const tx = to.transaction(stores.map((s) => s.name), 'readwrite');
      for (const s of stores) {
        const store = tx.objectStore(s.name);
        for (const row of s.rows) {
          if (s.keyPath === null) store.put(row.value, row.key);
          else store.put(row.value);
        }
      }
      await done(tx);
    }
  } finally {
    to.close();
  }
  return true;
}

const lastKey = (dataName) => `forge-game-last:${dataName}`;

function readLast(storage, dataName) {
  try {
    const raw = storage.getItem(lastKey(dataName));
    if (!raw) return null;
    const j = JSON.parse(raw);
    if (typeof j !== 'object' || j === null || typeof j.commit !== 'string') return null;
    return { commit: j.commit, builtAt: typeof j.builtAt === 'string' ? j.builtAt : null };
  } catch {
    return null;
  }
}

/**
 * Run before a build starts in this browser. The first time a build other than the last one
 * starts, back the saves up under the last build's commit, and on a move to an older build
 * put that build's backup back. Records the build as the last one run.
 * `build`: {commit, builtAt}. Returns {backedUpAs: short commit | null, restored: boolean}.
 */
export async function prepareGameSaves(dataName, build, opts = {}) {
  const idb = opts.idb ?? indexedDB;
  const storage = opts.storage ?? localStorage;
  const last = readLast(storage, dataName);
  const result = { backedUpAs: null, restored: false };
  if (last && last.commit !== build.commit) {
    const main = saveDbName(dataName);
    if (await copyIndexedDb(main, backupDbName(dataName, last.commit), idb)) {
      result.backedUpAs = shortCommit(last.commit);
    }
    if (isOlderBuild(build, last)) {
      result.restored = await copyIndexedDb(backupDbName(dataName, build.commit), main, idb);
    }
  }
  storage.setItem(lastKey(dataName), JSON.stringify({ commit: build.commit, builtAt: build.builtAt }));
  return result;
}

/** The start page: back up, tell the play page, open the build. A failed backup never stops play. */
export async function runStartPage(doc = document, win = window) {
  const d = doc.documentElement.dataset;
  const next = d.next ?? '';
  // Only a build of a game, on this origin.
  if (!/^\/games\/[a-z0-9_-]+\/b\/[0-9a-f]+\/index\.html\?data=[a-z0-9-]+$/.test(next)) return;
  const message = { type: GAME_SAVES_MESSAGE_TYPE, backedUpAs: null, restored: false, error: null };
  try {
    Object.assign(message, await prepareGameSaves(d.data ?? '', { commit: d.commit ?? '', builtAt: d.built || null }));
  } catch (e) {
    message.error = e instanceof Error ? e.message : String(e);
  }
  // Only a note about saves; the play page checks where it came from.
  if (win.parent && win.parent !== win) win.parent.postMessage(message, '*');
  win.location.replace(next);
}

if (typeof document !== 'undefined' && document.documentElement?.dataset?.next) {
  void runStartPage();
}
