import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { NOTE_KIND_LABELS, PICKABLE_NOTE_KINDS } from '@forge/sdk';
import type { Note, NoteKind, Project } from '@forge/sdk';
import { TagInput } from '../ui/TagInput.tsx';
import { useNoteUpdate } from './useNoteUpdate.ts';

export const selectClass =
  'px-2 py-1.5 bg-surface-secondary border border-border-default rounded text-text-primary text-sm focus:outline-none focus:ring-1 focus:ring-accent';

interface TriageBarProps {
  note: Note;
  projects: Project[];
  /** The caller's tag names, for suggestions. */
  knownTags?: string[];
  onChange: (note: Note) => void;
}

/**
 * Set one item's kind, project and tags (Flow C, AC-07, AC-10). Kind changes that the server
 * refuses (a bookmark with no link) show the server's reason. File and Archive live on the note's
 * header and its ⋯ menu since fix item 61.
 */
export function TriageBar({ note, projects, knownTags = [], onChange }: TriageBarProps) {
  const { save, busy, error } = useNoteUpdate(note, onChange);
  const kinds: NoteKind[] = PICKABLE_NOTE_KINDS.includes(note.kind)
    ? [...PICKABLE_NOTE_KINDS]
    : [note.kind, ...PICKABLE_NOTE_KINDS];

  return (
    <div className="flex flex-wrap items-center gap-2" aria-label="Triage">
      <select
        aria-label="Kind"
        className={selectClass}
        value={note.kind}
        disabled={busy}
        onChange={(e) => void save({ kind: e.target.value as NoteKind })}
      >
        {kinds.map((k) => (
          <option key={k} value={k}>{NOTE_KIND_LABELS[k]}</option>
        ))}
      </select>
      <select
        aria-label="Project"
        className={selectClass}
        value={note.projectId ?? ''}
        disabled={busy}
        onChange={(e) => void save({ projectId: e.target.value ? Number(e.target.value) : null })}
      >
        <option value="">No project</option>
        {projects.map((p) => (
          <option key={p.id} value={p.id}>{p.title}</option>
        ))}
      </select>
      <div className="basis-full max-w-xl">
        <TagInput
          label="Tags"
          tags={note.tags}
          known={knownTags}
          disabled={busy}
          onChange={(tags) => void save({ tags })}
        />
      </div>
      {error && <p role="alert" className="basis-full text-xs text-error">{error}</p>}
    </div>
  );
}

interface NoteDetailsProps extends TriageBarProps {
  /** Start unfolded (the Inbox, where sorting the item is the point). */
  defaultOpen?: boolean;
}

/**
 * The Details strip (fix item 61, "reading first"): one quiet line with the note's kind, project
 * and tags; "Details" unfolds the triage fields to change them.
 */
export function NoteDetails({ defaultOpen = false, ...props }: NoteDetailsProps) {
  const { note, projects } = props;
  const [open, setOpen] = useState(defaultOpen);
  const project = projects.find((p) => p.id === note.projectId)?.title ?? 'No project';
  return (
    <div className="rounded-md border border-border-subtle">
      <div className="flex items-center gap-2 px-3 py-1.5 text-sm text-text-secondary">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span>{NOTE_KIND_LABELS[note.kind]}</span>
          <span aria-hidden="true" className="text-text-muted">·</span>
          <span className="truncate">{project}</span>
          {note.tags.length > 0 && (
            <>
              <span aria-hidden="true" className="text-text-muted">·</span>
              <ul aria-label="Tags" className="flex flex-wrap gap-x-1.5">
                {note.tags.map((t) => (
                  <li key={t}>#{t}</li>
                ))}
              </ul>
            </>
          )}
        </div>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="flex flex-shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs text-text-muted hover:text-text-primary hover:bg-surface-tertiary"
        >
          Details
          <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
        </button>
      </div>
      {open && (
        <div className="border-t border-border-subtle px-3 py-2">
          <TriageBar {...props} />
        </div>
      )}
    </div>
  );
}
