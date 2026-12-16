import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { notePreview, notesApi, stripMarkdownSyntax } from '@forge/sdk';
import type { Note } from '@forge/sdk';
import { logger } from '../../utils/logger.ts';
import { captureRequest } from '../notes/captureRequest.ts';

const SHOWN = 5;
// The list endpoint pages by created_at; fetch one full page (the server's max)
// and pick the most recently *updated* from it.
const FETCH_LIMIT = 100;

/** Most recently updated first, top `n`. Pure. */
function recentlyUpdated(notes: Note[], n = SHOWN): Note[] {
  return [...notes].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)).slice(0, n);
}

export function QuickNotesWidget() {
  const [notes, setNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await notesApi.list({ limit: FETCH_LIMIT });
      setNotes(recentlyUpdated(data.notes));
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load notes');
      logger.warn('dashboard', 'Failed to load notes', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleCreate = async () => {
    const text = draft.trim();
    if (!text || saving) return;
    // Quick notes land in the inbox (AC-25), the same way as the Inbox capture box:
    // the line is the title (the whole text as body when longer), a link is a bookmark.
    setSaving(true);
    try {
      await notesApi.create(captureRequest(text));
      setDraft('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create note');
      logger.error('dashboard', 'Quick note create failed', err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col h-full gap-2">
      <input
        type="text"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && handleCreate()}
        disabled={saving}
        placeholder="Quick note…"
        aria-label="Quick note"
        className="px-3 py-1.5 text-sm bg-surface-primary border border-border-default rounded-md text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
      />
      {error && <p className="text-xs text-error">{error}</p>}
      <div className="flex-1 overflow-auto">
        {loading ? (
          <div className="flex items-center justify-center h-full text-text-muted text-sm">Loading...</div>
        ) : notes.length === 0 ? (
          !error && (
            <div className="flex items-center justify-center h-full text-text-muted text-sm">No notes yet</div>
          )
        ) : (
          <ul className="space-y-1">
            {notes.map((n) => {
              const preview = notePreview(stripMarkdownSyntax(n.bodyMd), 80);
              return (
                <li key={n.id}>
                  <Link
                    to={`/notes/${n.id}`}
                    className="block px-2 py-1 rounded hover:bg-surface-secondary transition-colors"
                  >
                    <p className="text-sm font-medium text-text-primary truncate">{n.title || 'Untitled'}</p>
                    {preview && <p className="text-xs text-text-muted truncate">{preview}</p>}
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
