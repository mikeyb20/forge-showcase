import { NOTE_KIND_LABELS, PICKABLE_NOTE_KINDS } from '@forge/sdk';
import type { NoteKind, Project } from '@forge/sdk';
import type { NotesView, StateFilter } from './notesView.ts';
import { selectClass } from './TriageBar.tsx';

const STATE_LABELS: Record<StateFilter, string> = {
  active: 'Inbox and filed',
  inbox: 'Inbox',
  filed: 'Filed',
  archived: 'Archived',
  all: 'Everything (with archived)',
};

interface NoteFiltersProps {
  view: NotesView;
  projects: Project[];
  onChange: (view: NotesView) => void;
}

/** The Items filter bar (Flow D, AC-08): kind, project and state. */
export function NoteFilters({ view, projects, onChange }: NoteFiltersProps) {
  return (
    <div className="flex flex-wrap gap-1.5" aria-label="Filters">
      <select
        aria-label="Filter by kind"
        className={selectClass}
        value={view.kind ?? ''}
        onChange={(e) => onChange({ ...view, kind: (e.target.value || null) as NoteKind | null })}
      >
        <option value="">All kinds</option>
        {PICKABLE_NOTE_KINDS.map((k) => (
          <option key={k} value={k}>{NOTE_KIND_LABELS[k]}</option>
        ))}
      </select>
      <select
        aria-label="Filter by project"
        className={selectClass}
        value={view.projectId ?? ''}
        onChange={(e) => onChange({ ...view, projectId: e.target.value ? Number(e.target.value) : null })}
      >
        <option value="">All projects</option>
        {projects.map((p) => (
          <option key={p.id} value={p.id}>{p.title}</option>
        ))}
      </select>
      <select
        aria-label="Filter by state"
        className={selectClass}
        value={view.state}
        onChange={(e) => onChange({ ...view, state: e.target.value as StateFilter })}
      >
        {(Object.keys(STATE_LABELS) as StateFilter[]).map((s) => (
          <option key={s} value={s}>{STATE_LABELS[s]}</option>
        ))}
      </select>
    </div>
  );
}
