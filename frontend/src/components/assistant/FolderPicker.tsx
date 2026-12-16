import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, Folder, Loader2 } from 'lucide-react';
import { assistantApi, errorMessage } from '@forge/sdk';
import type { AssistantFolder } from '@forge/sdk';
import { logger } from '../../utils/logger.ts';
import { Modal } from '../ui/Modal.tsx';

/** How many times a pending folder is asked again before giving up (about 15 s). */
const MAX_POLLS = 30;

interface FolderPickerProps {
  open: boolean;
  /** Start here when it sits under an approved folder; otherwise the list of approved folders. */
  start?: string;
  onPick: (path: string) => void;
  onClose: () => void;
}

interface View {
  path: string;
  parent: string | null;
  folders: AssistantFolder[];
  nextCursor: string | null;
}

/**
 * Admins: browse the folders the server may show (server.conf storage_browse_roots) and pick
 * one for a storage map row. Folders only; the server refuses anything outside those roots.
 * A sleeping drive answers "pending" first, so the picker asks again until it is ready.
 */
export function FolderPicker({ open, start = '', onPick, onClose }: FolderPickerProps) {
  const [view, setView] = useState<View | null>(null);
  const [loading, setLoading] = useState(false);
  const [waking, setWaking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef(0);

  const load = useCallback(async (path: string, cursor = '', fallback = false) => {
    const id = ++request.current;
    setLoading(true);
    setWaking(false);
    setError(null);
    try {
      for (let tries = 0; ; tries++) {
        const got = await assistantApi.browseFolders(path, cursor);
        if (id !== request.current) return;
        if ('pending' in got) {
          if (tries >= MAX_POLLS) throw new Error('The drive did not answer. Try again in a moment.');
          setWaking(true);
          await new Promise((r) => setTimeout(r, got.pollAfterMs));
          if (id !== request.current) return;
          continue;
        }
        setView((v) =>
          cursor && v
            ? { ...v, folders: [...v.folders, ...got.folders], nextCursor: got.nextCursor }
            : { path: got.path, parent: got.parent, folders: got.folders, nextCursor: got.nextCursor },
        );
        break;
      }
    } catch (e) {
      if (id !== request.current) return;
      // A typed path that isn't browsable: quietly start from the approved folders.
      if (fallback) {
        void load('');
        return;
      }
      logger.warn('api', 'Folder browse failed', e);
      setError(errorMessage(e, 'Could not open that folder.'));
    } finally {
      if (id === request.current) {
        setLoading(false);
        setWaking(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setView(null);
    const from = start.trim();
    void load(from.startsWith('/') ? from : '', '', from.startsWith('/'));
    const counter = request; // a request counter, not a DOM node: bumping it drops late replies
    return () => {
      counter.current++;
    };
  }, [open, start, load]);

  const atRoots = !view || view.path === '';

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Choose a folder"
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-md border border-border-default text-sm text-text-secondary hover:bg-surface-tertiary"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={atRoots || loading}
            onClick={() => view && onPick(view.path)}
            className="px-3 py-1.5 rounded-md bg-accent text-on-accent text-sm font-medium disabled:opacity-50"
          >
            Use this folder
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-2" data-testid="folder-picker">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            aria-label="Up one folder"
            disabled={!view || view.parent === null || loading}
            onClick={() => view && view.parent !== null && void load(view.parent)}
            className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-surface-tertiary disabled:opacity-40"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <p className="font-mono text-sm text-text-primary truncate" title={view?.path || undefined}>
            {atRoots ? 'Approved folders' : view?.path}
          </p>
        </div>

        {error && (
          <p role="alert" className="text-sm text-error">
            {error}
          </p>
        )}
        {waking && (
          <p role="status" className="flex items-center gap-2 text-sm text-text-muted">
            <Loader2 className="w-4 h-4 animate-spin" /> Waking the drive…
          </p>
        )}

        <ul className="max-h-72 overflow-y-auto rounded-md border border-border-default divide-y divide-border-default">
          {view?.folders.map((f) => (
            <li key={f.path}>
              <button
                type="button"
                disabled={loading}
                onClick={() => void load(f.path)}
                className="w-full flex items-center gap-2 px-3 py-2 text-left text-sm text-text-primary hover:bg-surface-tertiary disabled:opacity-60"
              >
                <Folder className="w-4 h-4 shrink-0 text-text-muted" />
                <span className={`truncate ${atRoots ? 'font-mono' : ''}`}>{f.name}</span>
              </button>
            </li>
          ))}
          {view && view.folders.length === 0 && !loading && (
            <li className="px-3 py-2 text-sm text-text-muted">No folders in here.</li>
          )}
          {!view && loading && !waking && <li className="px-3 py-2 text-sm text-text-muted">Loading…</li>}
        </ul>

        {view?.nextCursor && (
          <button
            type="button"
            disabled={loading}
            onClick={() => void load(view.path, view.nextCursor ?? '')}
            className="self-start text-xs text-text-muted hover:text-text-primary hover:underline disabled:opacity-50"
          >
            Show more folders
          </button>
        )}
        <p className="text-xs text-text-muted">
          Only the folders set in server.conf (storage_browse_roots) can be opened. Files are never listed.
        </p>
      </div>
    </Modal>
  );
}
