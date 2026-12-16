import type { NoteKind, NoteListParams } from '@forge/sdk';

/**
 * Which slice of the one Notes page is showing (F-01, F-02, AC-51), read from and
 * written to the URL so every view has a link:
 *   /notes?view=inbox                       the Inbox (AC-06)
 *   /notes?kind=report                      Reports (AC-52)
 *   /notes?kind=idea&project=3&state=all    Items with filters (Flow D)
 *   ...&tag=rust&tag=cli                    with every one of these tags (AC-11)
 */
export type NotesTab = 'inbox' | 'all' | 'reports';
/** active = inbox + filed (the server default), all = active + archived (AC-08). */
export type StateFilter = 'active' | 'inbox' | 'filed' | 'archived' | 'all';

export interface NotesView {
  tab: NotesTab;
  kind: NoteKind | null;
  projectId: number | null;
  state: StateFilter;
  /** Picked tag filters; an item must have all of them. */
  tags: string[];
}

const KINDS: readonly NoteKind[] = ['note', 'idea', 'bookmark', 'howto', 'config', 'report'];
const STATES: readonly StateFilter[] = ['active', 'inbox', 'filed', 'archived', 'all'];

export function parseNotesView(params: URLSearchParams): NotesView {
  const tags = params.getAll('tag').map((t) => t.trim()).filter(Boolean);
  if (params.get('view') === 'inbox') {
    return { tab: 'inbox', kind: null, projectId: null, state: 'inbox', tags };
  }
  const kindParam = params.get('kind');
  const kind = KINDS.find((k) => k === kindParam) ?? null;
  if (kind === 'report') return { tab: 'reports', kind, projectId: null, state: 'active', tags: [] };
  const project = Number(params.get('project'));
  const stateParam = params.get('state');
  return {
    tab: 'all',
    kind,
    projectId: Number.isInteger(project) && project > 0 ? project : null,
    state: STATES.find((s) => s === stateParam) ?? 'active',
    tags,
  };
}

/** The list request for a view (cursor added by the caller). */
export function listParamsFor(v: NotesView): NoteListParams {
  const p: NoteListParams = {};
  if (v.kind) p.kind = v.kind;
  if (v.projectId !== null) p.projectId = v.projectId;
  if (v.state === 'all') p.includeArchived = true;
  else if (v.state !== 'active') p.state = v.state;
  if (v.tags.length > 0) p.tags = v.tags;
  return p;
}

/** The query string (with "?", or "") that shows this view. */
export function notesQuery(v: NotesView): string {
  const q = new URLSearchParams();
  if (v.tab === 'inbox') q.set('view', 'inbox');
  else if (v.tab === 'reports') q.set('kind', 'report');
  else {
    if (v.kind) q.set('kind', v.kind);
    if (v.projectId !== null) q.set('project', String(v.projectId));
    if (v.state !== 'active') q.set('state', v.state);
  }
  if (v.tab !== 'reports') for (const t of v.tags) q.append('tag', t);
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** True when any filter narrows the All tab (for the empty-state text). */
export function isFiltered(v: NotesView): boolean {
  if (v.tab === 'reports') return false;
  return v.tags.length > 0 || (v.tab === 'all' && (v.kind !== null || v.projectId !== null || v.state !== 'active'));
}

/** Whether a note (after an edit) still belongs in the list for this view. */
export function matchesView(
  n: { kind: NoteKind; state: string; projectId: number | null; tags: string[] },
  v: NotesView,
): boolean {
  const has = (t: string) => n.tags.some((x) => x.toLowerCase() === t.toLowerCase());
  if (!v.tags.every(has)) return false;
  if (v.kind !== null && n.kind !== v.kind) return false;
  if (v.projectId !== null && n.projectId !== v.projectId) return false;
  switch (v.state) {
    case 'active': return n.state !== 'archived';
    case 'all': return true;
    default: return n.state === v.state;
  }
}

const STATE_SUMMARY: Record<StateFilter, string | null> = {
  active: null,
  inbox: 'Inbox',
  filed: 'Filed',
  archived: 'Archived',
  all: 'With archived',
};

/**
 * One muted line beside the Filter button (fix item 61): what the list is narrowed to, e.g.
 * "All kinds · all tags" or "Idea · Forge · #rust". `kindLabel` maps a kind to its label.
 */
export function filterSummary(
  v: NotesView,
  projectTitle: (id: number) => string | null,
  kindLabel: (k: NoteKind) => string,
): string {
  const parts: string[] = [];
  if (v.tab === 'all') {
    parts.push(v.kind ? kindLabel(v.kind) : 'All kinds');
    if (v.projectId !== null) parts.push(projectTitle(v.projectId) ?? 'Project');
    const state = STATE_SUMMARY[v.state];
    if (state) parts.push(state);
  }
  parts.push(v.tags.length > 0 ? v.tags.map((t) => `#${t}`).join(' ') : 'all tags');
  return parts.join(' · ');
}
