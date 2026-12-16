import { useState } from 'react';
import { notesApi } from '@forge/sdk';
import type { Note, UpdateNoteRequest } from '@forge/sdk';
import { logger } from '../../utils/logger.ts';

/**
 * Saves a change to one note and reports the saved note; a refused change keeps the server's
 * reason in `error` (a bookmark with no link, AC-07).
 */
export function useNoteUpdate(note: Note, onChange: (note: Note) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async (patch: UpdateNoteRequest) => {
    setBusy(true);
    try {
      onChange(await notesApi.update(note.id, patch));
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
      logger.warn('ui', 'Note update failed', err);
    } finally {
      setBusy(false);
    }
  };
  return { save, busy, error };
}
