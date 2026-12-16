import { useState } from 'react';
import { notesApi } from '@forge/sdk';
import { captureRequest } from './captureRequest.ts';
import type { Note } from '@forge/sdk';
import { logger } from '../../utils/logger.ts';


interface InboxCaptureProps {
  onCaptured: (note: Note) => void;
  label?: string;
  placeholder?: string;
  className?: string;
}

/**
 * The capture box (Flow B, AC-25, AC-26): Enter saves the line to the inbox and hands
 * the new note back so the list can show it without a reload.
 */
export function InboxCapture({
  onCaptured,
  label = 'Capture to inbox',
  placeholder = 'Capture a thought or paste a link…',
  className = '',
}: InboxCaptureProps) {
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const save = async () => {
    if (!draft.trim() || saving) return;
    setSaving(true);
    try {
      const note = await notesApi.create(captureRequest(draft));
      setDraft('');
      setError('');
      onCaptured(note);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save');
      logger.warn('ui', 'Inbox capture failed', err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={className}>
      <input
        type="text"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void save();
          }
        }}
        disabled={saving}
        placeholder={placeholder}
        aria-label={label}
        className="w-full px-3 py-1.5 text-sm bg-surface-primary border border-border-default rounded-md text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
      />
      {error && <p role="alert" className="mt-1 text-xs text-error">{error}</p>}
    </div>
  );
}
