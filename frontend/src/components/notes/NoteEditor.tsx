import { useCallback, useState } from 'react';
import {
  NOTE_KIND_LABELS,
  NoteConflictError,
  PICKABLE_NOTE_KINDS,
  noteFieldsError,
  notesApi,
} from '@forge/sdk';
import { useMyProjects, useTagNames } from '@forge/sdk-react';
import { TagInput } from '../ui/TagInput.tsx';
import { Button } from '../ui/Button.tsx';
import { Input } from '../ui/Input.tsx';
import { logger } from '../../utils/logger.ts';
import type { Note, NoteKind } from '@forge/sdk';
import { selectClass } from './TriageBar.tsx';

interface NoteEditorProps {
  note?: Note | null;
  onSave: (note: Note) => void;
  onCancel: () => void;
}

export function NoteEditor({ note, onSave, onCancel }: NoteEditorProps) {
  const [title, setTitle] = useState(note?.title ?? '');
  const [bodyMd, setBodyMd] = useState(note?.bodyMd ?? '');
  const [kind, setKind] = useState<NoteKind>(note?.kind ?? 'note');
  const [url, setUrl] = useState(note?.url ?? '');
  const [projectId, setProjectId] = useState<number | null>(note?.projectId ?? null);
  const [tags, setTags] = useState<string[]>(note?.tags ?? []);
  const projects = useMyProjects();
  const tagNames = useTagNames();
  const kinds: NoteKind[] = PICKABLE_NOTE_KINDS.includes(kind) ? [...PICKABLE_NOTE_KINDS] : [kind, ...PICKABLE_NOTE_KINDS];
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // E14: the updatedAt this edit is based on; the server refuses a save if the note
  // changed since. `conflict` holds that newer version until he picks a side.
  const [base, setBase] = useState(note?.updatedAt);
  const [conflict, setConflict] = useState<Note | null>(null);

  const save = useCallback(
    async (onBase: string | undefined) => {
      const problem = noteFieldsError({ title, kind, url });
      if (problem) {
        setError(problem);
        return;
      }
      const link = url.trim();
      const fields = {
        title: title.trim(),
        bodyMd,
        kind,
        projectId,
        tags,
        // Leaving the link empty clears it on edit; a new note just omits it.
        ...(link ? { url: link } : note?.url ? { url: null } : {}),
      };
      setSaving(true);
      setError('');
      setConflict(null);
      try {
        const saved = note
          ? await notesApi.update(note.id, { ...fields, ...(onBase ? { baseUpdatedAt: onBase } : {}) })
          : await notesApi.create(fields);
        setBase(saved.updatedAt);
        onSave(saved);
      } catch (err) {
        if (err instanceof NoteConflictError) {
          setConflict(err.current);
        } else {
          const msg = err instanceof Error ? err.message : 'Failed to save note';
          setError(msg);
        }
        logger.warn('ui', 'Failed to save note', err);
      } finally {
        setSaving(false);
      }
    },
    [title, bodyMd, kind, url, projectId, tags, note, onSave],
  );

  const handleSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      void save(base);
    },
    [save, base],
  );

  // Keep mine: save this form again, on top of the other device's save.
  const keepMine = useCallback(() => {
    if (!conflict) return;
    setBase(conflict.updatedAt);
    void save(conflict.updatedAt);
  }, [conflict, save]);

  // Load theirs: drop this edit and show the other device's version.
  const loadTheirs = useCallback(() => {
    if (!conflict) return;
    setTitle(conflict.title);
    setBodyMd(conflict.bodyMd);
    setKind(conflict.kind);
    setUrl(conflict.url ?? '');
    setProjectId(conflict.projectId);
    setTags(conflict.tags);
    setBase(conflict.updatedAt);
    setConflict(null);
  }, [conflict]);

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="max-w-2xl mx-auto">
        <h2 className="text-lg font-semibold text-text-primary mb-4">
          {note ? 'Edit Note' : 'New Note'}
        </h2>

        {conflict && (
          <div
            role="alert"
            className="mb-4 p-3 bg-warning/10 border border-warning/30 rounded text-sm text-text-primary"
          >
            <p className="font-medium">Changed on another device</p>
            <p className="mt-1 text-text-secondary">
              This note was saved somewhere else after you opened it. Keep your version, or load
              the other one (your changes here are dropped).
            </p>
            <div className="flex gap-3 mt-3">
              <Button type="button" onClick={keepMine} loading={saving}>
                Keep mine
              </Button>
              <Button type="button" variant="ghost" onClick={loadTheirs} disabled={saving}>
                Load theirs
              </Button>
            </div>
          </div>
        )}

        {error && (
          <div className="mb-4 p-3 bg-error/10 border border-error/30 rounded text-sm text-error">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <Input
            id="note-title"
            label="Title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={255}
            placeholder="Note title"
          />

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="note-kind" className="block text-sm font-medium text-text-secondary mb-1">
                Kind
              </label>
              <select
                id="note-kind"
                className={`w-full ${selectClass}`}
                value={kind}
                onChange={(e) => setKind(e.target.value as NoteKind)}
              >
                {kinds.map((k) => (
                  <option key={k} value={k}>{NOTE_KIND_LABELS[k]}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="note-project" className="block text-sm font-medium text-text-secondary mb-1">
                Project
              </label>
              <select
                id="note-project"
                className={`w-full ${selectClass}`}
                value={projectId ?? ''}
                onChange={(e) => setProjectId(e.target.value ? Number(e.target.value) : null)}
              >
                <option value="">No project</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>{p.title}</option>
                ))}
              </select>
            </div>
          </div>

          <Input
            id="note-url"
            label={kind === 'bookmark' ? 'Link' : 'Link (optional)'}
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            maxLength={2048}
            placeholder="https://"
          />

          <TagInput id="note-tags" tags={tags} onChange={setTags} known={tagNames.names} />

          <div>
            <label
              htmlFor="note-body"
              className="block text-sm font-medium text-text-secondary mb-1"
            >
              Body (Markdown)
            </label>
            <textarea
              id="note-body"
              value={bodyMd}
              onChange={(e) => setBodyMd(e.target.value)}
              rows={16}
              className="w-full bg-surface-tertiary border border-border-default rounded-md px-3 py-2
                         text-text-primary placeholder:text-text-muted font-mono
                         focus:outline-none focus:border-border-focus focus:ring-1 focus:ring-accent/50
                         transition-colors resize-y"
              placeholder="# Heading&#10;&#10;Write your note in markdown..."
            />
          </div>

          <div className="flex gap-3 pt-2">
            <Button type="submit" loading={saving} disabled={!title.trim()}>
              {note ? 'Save' : 'Create'}
            </Button>
            <Button type="button" variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
