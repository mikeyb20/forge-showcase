import { useEffect, useState } from 'react';
import { FolderOpen, Plus, Trash2 } from 'lucide-react';
import { ASSISTANT_STORAGE_MAP_LIMITS, assistantApi, errorMessage } from '@forge/sdk';
import type { AssistantStorageEntry, AssistantStorageMap } from '@forge/sdk';
import { logger } from '../../utils/logger.ts';
import { FolderPicker } from './FolderPicker.tsx';
import { SettingsSection } from './SettingsSection.tsx';

const cell =
  'w-full rounded-md border border-border-default bg-surface-primary px-2 py-1 text-sm text-text-primary ' +
  'focus:outline-none focus:ring-2 focus:ring-accent disabled:opacity-60';

type Limits = AssistantStorageMap['limits'];

/** The first problem with one row, as the server would name it; null when it is fine. */
// eslint-disable-next-line react-refresh/only-export-components
export function storageEntryProblem(e: AssistantStorageEntry, limits: Limits): string | null {
  const name = e.name.trim();
  const path = e.path.trim();
  if (!name) return 'Give it a name.';
  if (name.length > limits.maxName) return `Name: at most ${limits.maxName} characters.`;
  if (!path.startsWith('/')) return 'Path: an absolute path, starting with /.';
  if (path.includes('..')) return 'Path: no "..".';
  if (path.length > limits.maxPath) return `Path: at most ${limits.maxPath} characters.`;
  if (e.note.trim().length > limits.maxNote) return `Note: at most ${limits.maxNote} characters.`;
  return null;
}

/**
 * Admins: where things live on the server, for the Assistant's where_is skill ("Library
 * packs → /mnt/storage/library"). The Assistant only points at these paths; it never reads
 * inside them. Entries marked admin-only are never shown to members.
 */
export function StorageMapSection() {
  const [saved, setSaved] = useState<AssistantStorageMap | null>(null);
  const [rows, setRows] = useState<AssistantStorageEntry[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [done, setDone] = useState(false);
  /** The row whose path the folder picker fills; null when it is closed. */
  const [picking, setPicking] = useState<number | null>(null);

  useEffect(() => {
    let live = true;
    assistantApi
      .storageMap()
      .then((m) => {
        if (!live) return;
        setSaved(m);
        setRows(m.entries);
      })
      .catch((e) => {
        logger.warn('api', 'Storage map fetch failed', e);
        if (live) setLoadError(errorMessage(e, 'Could not load the storage map.'));
      });
    return () => {
      live = false;
    };
  }, []);

  const limits = saved?.limits ?? ASSISTANT_STORAGE_MAP_LIMITS;
  const dirty = !!saved && JSON.stringify(saved.entries) !== JSON.stringify(rows);
  const problems = rows.map((r) => storageEntryProblem(r, limits));
  const names = rows.map((r) => r.name.trim().toLowerCase());
  const duplicate = names.findIndex((n, i) => n !== '' && names.indexOf(n) !== i);
  const firstProblem = problems.findIndex((p) => p !== null);

  const edit = (i: number, change: Partial<AssistantStorageEntry>) => {
    setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...change } : r)));
    setDone(false);
  };

  const save = async () => {
    if (firstProblem !== -1 || duplicate !== -1) return;
    setSaving(true);
    setSaveError(null);
    try {
      const m = await assistantApi.updateStorageMap(
        rows.map((r) => ({ ...r, name: r.name.trim(), path: r.path.trim(), note: r.note.trim() })),
      );
      setSaved(m);
      setRows(m.entries);
      setDone(true);
    } catch (e) {
      logger.warn('api', 'Storage map save failed', e);
      setSaveError(errorMessage(e, 'Could not save the storage map.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsSection
      title="Storage map"
      hint="Where things live on the server, so the Assistant can answer “where are the backups?”. It only points at these paths and never reads inside them. Members don't see admin-only places."
    >
      {loadError && (
        <p role="alert" className="text-sm text-error">
          {loadError}
        </p>
      )}
      {saved && (
        <div className="flex flex-col gap-2" data-testid="storage-map">
          {rows.length === 0 ? (
            <p className="text-sm text-text-muted">Nothing written down yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-text-muted">
                    <th className="font-medium pb-1 pr-2 w-[22%]">Name</th>
                    <th className="font-medium pb-1 pr-2 w-[30%]">Path</th>
                    <th className="font-medium pb-1 pr-2">What's there</th>
                    <th className="font-medium pb-1 pr-2 whitespace-nowrap">Admins only</th>
                    <th className="pb-1">
                      <span className="sr-only">Remove</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={i} className="align-top">
                      <td className="pr-2 py-1">
                        <input
                          className={cell}
                          aria-label={`Name ${i + 1}`}
                          value={r.name}
                          maxLength={limits.maxName}
                          placeholder="Library packs"
                          onChange={(e) => edit(i, { name: e.target.value })}
                        />
                      </td>
                      <td className="pr-2 py-1">
                        <div className="flex items-center gap-1">
                          <input
                            className={`${cell} font-mono`}
                            aria-label={`Path ${i + 1}`}
                            value={r.path}
                            maxLength={limits.maxPath}
                            placeholder="/mnt/storage/library"
                            onChange={(e) => edit(i, { path: e.target.value })}
                          />
                          {saved.browseEnabled && (
                            <button
                              type="button"
                              aria-label={`Browse for path ${i + 1}`}
                              title="Browse folders"
                              onClick={() => setPicking(i)}
                              className="p-1.5 rounded text-text-muted hover:text-text-primary hover:bg-surface-tertiary"
                            >
                              <FolderOpen className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="pr-2 py-1">
                        <input
                          className={cell}
                          aria-label={`Note ${i + 1}`}
                          value={r.note}
                          maxLength={limits.maxNote}
                          placeholder="Kiwix ZIM files"
                          onChange={(e) => edit(i, { note: e.target.value })}
                        />
                        {(problems[i] || duplicate === i) && (
                          <p className="text-[11px] text-error mt-0.5">{problems[i] ?? 'This name is used twice.'}</p>
                        )}
                      </td>
                      <td className="pr-2 py-1 text-center">
                        <input
                          type="checkbox"
                          aria-label={`Admins only ${i + 1}`}
                          checked={r.adminOnly}
                          onChange={(e) => edit(i, { adminOnly: e.target.checked })}
                        />
                      </td>
                      <td className="py-1">
                        <button
                          type="button"
                          aria-label={`Remove ${r.name || `row ${i + 1}`}`}
                          onClick={() => {
                            setRows((rs) => rs.filter((_, k) => k !== i));
                            setDone(false);
                          }}
                          className="p-1.5 rounded text-text-muted hover:text-error hover:bg-surface-tertiary"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={rows.length >= limits.maxEntries}
              onClick={() => {
                setRows((rs) => [...rs, { name: '', path: '', note: '', adminOnly: false }]);
                setDone(false);
              }}
              className="flex items-center gap-1 px-3 py-1.5 rounded-md border border-border-default text-sm
                         text-text-secondary hover:bg-surface-tertiary disabled:opacity-50"
            >
              <Plus className="w-4 h-4" /> Add a place
            </button>
            <button
              type="button"
              onClick={() => void save()}
              disabled={!dirty || saving || firstProblem !== -1 || duplicate !== -1}
              className="px-3 py-1.5 rounded-md bg-accent text-on-accent text-sm font-medium disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save storage map'}
            </button>
            {dirty && (
              <button
                type="button"
                onClick={() => {
                  setRows(saved.entries);
                  setSaveError(null);
                }}
                className="text-xs text-text-muted hover:text-text-primary hover:underline"
              >
                Undo changes
              </button>
            )}
            <span className="text-xs text-text-muted">
              {rows.length} of {limits.maxEntries}
            </span>
            {saveError && (
              <p role="alert" className="text-sm text-error">
                {saveError}
              </p>
            )}
            {done && !dirty && !saveError && (
              <p role="status" className="text-sm text-success">
                Storage map saved.
              </p>
            )}
          </div>
          {saved.browseEnabled && (
            <FolderPicker
              open={picking !== null}
              start={picking !== null ? (rows[picking]?.path ?? '') : ''}
              onClose={() => setPicking(null)}
              onPick={(path) => {
                if (picking !== null) edit(picking, { path });
                setPicking(null);
              }}
            />
          )}
        </div>
      )}
    </SettingsSection>
  );
}
