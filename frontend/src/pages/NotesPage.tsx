import { useCallback, useEffect, useState } from 'react';
import { Link, useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ExternalLink, Filter, Plus } from 'lucide-react';
import { AppShell } from '../components/layout/AppShell.tsx';
import { NoteEditor } from '../components/notes/NoteEditor.tsx';
import { Button } from '../components/ui/Button.tsx';
import { EmptyState } from '../components/ui/EmptyState.tsx';
import { ErrorState } from '../components/ui/ErrorState.tsx';
import { OverflowMenu } from '../components/ui/OverflowMenu.tsx';
import { formatDateTime } from '../utils/formatDate.ts';
import { NoteCard } from '../components/notes/NoteCard.tsx';
import { Markdown } from '../components/ui/Markdown.tsx';
import { ReportReader } from '../components/reports/ReportReader.tsx';
import { ReportPicker } from '../components/reports/ReportPicker.tsx';
import { CheckNowButton } from '../components/reports/CheckNowButton.tsx';
import { useImportStatus } from '../components/reports/useImportStatus.ts';
import { InboxCapture } from '../components/notes/InboxCapture.tsx';
import { NoteFilters } from '../components/notes/NoteFilters.tsx';
import { NoteDetails } from '../components/notes/TriageBar.tsx';
import { useNoteUpdate } from '../components/notes/useNoteUpdate.ts';
import { TagFilter } from '../components/notes/TagFilter.tsx';
import {
  filterSummary,
  isFiltered,
  listParamsFor,
  matchesView,
  notesQuery,
  parseNotesView,
  type NotesView,
} from '../components/notes/notesView.ts';
import { useAuth } from '../hooks/useAuth.ts';
import { useInboxCount } from '../hooks/useInboxCount.ts';
import { useMyProjects, useTagNames } from '@forge/sdk-react';
import {
  isImportedNote,
  noteKindLabel,
  noteStateActions,
  notesApi,
} from '@forge/sdk';
import { logger } from '../utils/logger.ts';
import { safeHttpUrl } from '@forge/sdk';
import type { Note, Project } from '@forge/sdk';

type ViewMode = 'detail' | 'create' | 'edit';

export function NotesPage() {
  const { noteId } = useParams<{ noteId?: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  // One Notes page (AC-51): Inbox, All (with filters) or Reports, from the URL.
  // Reports = notes of kind report, newest first by the report's date (AC-52, AC-56).
  const view = parseNotesView(searchParams);
  const viewKey = notesQuery(view);
  const reportsMode = view.tab === 'reports';
  const inboxMode = view.tab === 'inbox';
  const query = viewKey;
  const projects = useMyProjects();
  const inbox = useInboxCount();
  const tagNames = useTagNames();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  const [notes, setNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState(true);
  const [active, setActive] = useState<Note | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('detail');
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [listError, setListError] = useState('');
  const [noteError, setNoteError] = useState('');
  // Filters and tags sit behind one Filter button (fix item 61); open when the URL narrows the list.
  const [filtersOpen, setFiltersOpen] = useState(() => isFiltered(view));

  const loadNotes = useCallback(async (cursor?: string) => {
    try {
      setListError('');
      const data = await notesApi.list({
        ...(cursor ? { cursor } : {}),
        ...listParamsFor(parseNotesView(new URLSearchParams(viewKey))),
      });
      setNotes((prev) => (cursor ? [...prev, ...data.notes] : data.notes));
      setHasMore(data.hasMore);
      setNextCursor(data.nextCursor);
    } catch (e) {
      logger.warn('ui', 'Failed to load notes', e);
      setListError(e instanceof Error && e.message ? e.message : 'The server did not answer.');
    } finally {
      setLoading(false);
    }
  }, [viewKey]);

  useEffect(() => {
    setLoading(true);
    loadNotes();
  }, [loadNotes]);

  const importState = useImportStatus(reportsMode && isAdmin, () => void loadNotes());

  // Reports opened with no report chosen (e.g. from the "brief ready"
  // notification, AC-55): open the newest one.
  useEffect(() => {
    if (reportsMode && !noteId && !loading && notes.length > 0) {
      navigate(`/notes/${notes[0].id}${query}`, { replace: true });
    }
  }, [reportsMode, noteId, loading, notes, navigate, query]);

  // Load active note when the URL changes.
  useEffect(() => {
    setNoteError('');
    if (!noteId) {
      setActive(null);
      setViewMode('detail');
      return;
    }
    const id = parseInt(noteId, 10);
    if (isNaN(id)) {
      setNoteError('This note does not exist.');
      return;
    }
    notesApi
      .get(id)
      .then((data) => {
        setActive(data);
        setViewMode('detail');
      })
      .catch((e) => {
        logger.warn('ui', 'Failed to load note', e);
        setActive(null);
        setNoteError(e instanceof Error && e.message ? e.message : 'Could not open this note.');
      });
  }, [noteId]);

  const handleSelect = useCallback(
    (id: number) => {
      navigate(`/notes/${id}${query}`);
      setViewMode('detail');
    },
    [navigate, query],
  );

  const handleCreate = useCallback(() => {
    setViewMode('create');
    setActive(null);
  }, []);

  const handleEdit = useCallback(() => {
    setViewMode('edit');
  }, []);

  const handleSave = useCallback(
    (saved: Note) => {
      void inbox.refresh();
      tagNames.reload();
      setNotes((prev) => {
        if (!matchesView(saved, view)) return prev.filter((n) => n.id !== saved.id);
        return viewMode === 'create' ? [saved, ...prev] : prev.map((n) => (n.id === saved.id ? saved : n));
      });
      setActive(saved);
      setViewMode('detail');
      navigate(`/notes/${saved.id}${query}`);
    },
    [viewMode, navigate, inbox, tagNames, view, query],
  );

  const handleDelete = useCallback(async () => {
    if (!active) return;
    if (!window.confirm('Delete this note?')) return;
    try {
      await notesApi.remove(active.id);
      setNotes((prev) => prev.filter((n) => n.id !== active.id));
      setActive(null);
      setViewMode('detail');
      navigate('/notes', { replace: true });
    } catch (e) {
      logger.warn('ui', 'Failed to delete note', e);
    }
  }, [active, navigate]);

  const handleCancel = useCallback(() => {
    setViewMode('detail');
  }, []);

  // New capture (AC-26): show it at the top without a reload.
  const handleCaptured = useCallback(
    (note: Note) => {
      setNotes((prev) => [note, ...prev]);
      void inbox.refresh();
    },
    [inbox],
  );

  // Triage (AC-07): an item that no longer fits the view leaves the list, and in the
  // Inbox the next item opens so he can keep going.
  const handleTriaged = useCallback(
    (saved: Note) => {
      void inbox.refresh();
      tagNames.reload();
      if (matchesView(saved, view)) {
        setNotes((prev) => prev.map((n) => (n.id === saved.id ? saved : n)));
        setActive(saved);
        return;
      }
      const at = notes.findIndex((n) => n.id === saved.id);
      const rest = notes.filter((n) => n.id !== saved.id);
      setNotes(rest);
      const next = inboxMode ? rest[Math.min(Math.max(at, 0), rest.length - 1)] : undefined;
      navigate(next ? `/notes/${next.id}${query}` : `/notes${query}`, { replace: true });
    },
    [inbox, tagNames, view, notes, inboxMode, navigate, query],
  );

  const showView = useCallback((v: NotesView) => navigate(`/notes${notesQuery(v)}`), [navigate]);
  const tabClass = (on: boolean) =>
    `px-2 py-1 rounded ${on ? 'bg-accent-muted text-accent' : 'text-text-muted hover:text-text-primary'}`;
  const tabLinks = (
    <>
      <Link to="/notes?view=inbox" role="tab" aria-selected={inboxMode} className={tabClass(inboxMode)}>
        Inbox
        {inbox.count > 0 && (
          <span aria-label={`${inbox.count} in inbox`} className="ml-1 tabular-nums">
            {inbox.count}
          </span>
        )}
      </Link>
      <Link to="/notes" role="tab" aria-selected={view.tab === 'all'} className={tabClass(view.tab === 'all')}>
        All
      </Link>
      <Link to="/notes?kind=report" role="tab" aria-selected={reportsMode} className={tabClass(reportsMode)}>
        Reports
      </Link>
    </>
  );

  // One pane at a time below md, and a full-width list on any screen while no note is open
  // (fix item 61: the list comes first; a note opens as its own screen with a back arrow).
  const showingNote = Boolean(noteId) || viewMode === 'create';
  const backToList = `/notes${query}`;

  return (
    <AppShell>
      <div className="flex h-full">
        {/* Note list (Inbox, All). Reports have no side list: a picker sits above the
            reader instead (fix list 22, layout C). */}
        {!reportsMode && (
          <div
            data-testid="notes-list-pane"
            className={`bg-surface-secondary border-r border-border-default overflow-y-auto flex-col ${
              showingNote ? 'hidden md:flex md:w-72 md:flex-shrink-0' : 'flex flex-1 min-w-0'
            }`}
          >
            <div className="px-3 py-3 border-b border-border-subtle flex items-center justify-between">
              <h1 className={showingNote ? 'text-sm font-semibold text-text-primary' : 'text-xl font-semibold text-text-primary'}>
                {inboxMode ? 'Inbox' : 'Notes'}
              </h1>
              <button
                onClick={handleCreate}
                className="p-1 rounded hover:bg-surface-tertiary text-text-muted hover:text-text-primary transition-colors"
                title="New note"
                aria-label="New note"
              >
                <Plus size={18} />
              </button>
            </div>
            <div className="px-3 py-2 border-b border-border-subtle flex gap-1 text-xs" role="tablist">
              {tabLinks}
            </div>
            {inboxMode && (
              <InboxCapture onCaptured={handleCaptured} className="px-3 py-2 border-b border-border-subtle" />
            )}
            {(view.tab === 'all' || tagNames.names.length > 0) && (
              <div className="px-3 py-2 border-b border-border-subtle">
                <div className="flex items-center gap-2 min-w-0">
                  <button
                    type="button"
                    aria-expanded={filtersOpen}
                    onClick={() => setFiltersOpen((v) => !v)}
                    className={`flex flex-shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium ring-1 ring-inset transition-colors ${
                      filtersOpen || isFiltered(view)
                        ? 'bg-tonal text-on-tonal ring-tonal-border hover:bg-tonal-hover'
                        : 'text-text-secondary ring-border-default hover:bg-surface-tertiary'
                    }`}
                  >
                    <Filter className="w-3.5 h-3.5" aria-hidden="true" />
                    Filter
                  </button>
                  <span className="truncate text-xs text-text-muted" data-testid="notes-filter-summary">
                    {filterSummary(view, projectTitleOf(projects), noteKindLabel)}
                  </span>
                </div>
                {filtersOpen && (
                  <div className="mt-2 flex flex-col gap-2">
                    {view.tab === 'all' && <NoteFilters view={view} projects={projects} onChange={showView} />}
                    {tagNames.names.length > 0 && (
                      <TagFilter known={tagNames.names} picked={view.tags} onChange={(tags) => showView({ ...view, tags })} />
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="flex-1 overflow-y-auto">
              {loading ? (
                <div className="p-4 text-sm text-text-muted">Loading...</div>
              ) : listError ? (
                <ErrorState title="Couldn't load notes" description={listError} onRetry={() => void loadNotes()} />
              ) : notes.length === 0 ? (
                inboxMode && view.tags.length === 0 ? (
                  <EmptyState title="Inbox is clear" description="Type above and press Enter to capture." />
                ) : isFiltered(view) ? (
                  <EmptyState title="Nothing here yet" />
                ) : (
                  <EmptyState
                    title="No notes yet"
                    action={<Button onClick={handleCreate}>New note</Button>}
                  />
                )
              ) : (
                <>
                  <ul className="flex flex-col p-1.5" aria-label="Notes">
                    {notes.map((n) => (
                      <li key={n.id}>
                        <NoteCard note={n} active={active?.id === n.id} onSelect={() => handleSelect(n.id)} />
                      </li>
                    ))}
                  </ul>
                  {hasMore && (
                    <button
                      onClick={() => nextCursor && loadNotes(nextCursor)}
                      className="w-full py-2 text-xs text-accent hover:text-accent/80 transition-colors"
                    >
                      Load more
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        )}

        {/* Main area */}
        <div
          className={`flex-1 flex-col min-w-0 ${reportsMode || showingNote ? 'flex' : 'hidden'}`}
        >
          {reportsMode && (
            <div className="px-3 py-2 border-b border-border-subtle flex flex-wrap items-center gap-x-3 gap-y-2">
              <div className="flex gap-1 text-xs" role="tablist">
                {tabLinks}
              </div>
              {isAdmin && (
                <div className="ml-auto">
                  <CheckNowButton state={importState} />
                </div>
              )}
            </div>
          )}
          {reportsMode && !loading && listError && !noteId ? (
            <ErrorState title="Couldn't load reports" description={listError} onRetry={() => void loadNotes()} />
          ) : reportsMode && !loading && notes.length === 0 ? (
            <EmptyState title="No reports yet" description="Briefs appear here after an import check." />
          ) : viewMode === 'create' ? (
            <NoteEditor onSave={handleSave} onCancel={handleCancel} />
          ) : viewMode === 'edit' && active ? (
            <NoteEditor note={active} onSave={handleSave} onCancel={handleCancel} />
          ) : active && isImportedNote(active) ? (
            <ReportReader
              note={active}
              toolbar={
                reportsMode ? (
                  <ReportPicker
                    note={active}
                    reports={notes}
                    hasMore={hasMore}
                    onLoadMore={() => nextCursor && void loadNotes(nextCursor)}
                    hrefFor={(id) => `/notes/${id}${query}`}
                  />
                ) : undefined
              }
            />
          ) : active ? (
            <NoteView
              key={active.id}
              note={active}
              projects={projects}
              knownTags={tagNames.names}
              inbox={active.state === 'inbox'}
              backTo={backToList}
              onEdit={handleEdit}
              onDelete={handleDelete}
              onChange={handleTriaged}
            />
          ) : noteError ? (
            <ErrorState
              title="Couldn't open this note"
              description={noteError}
              action={
                <Link to={backToList} className="text-sm text-accent hover:underline">
                  Back to notes
                </Link>
              }
            />
          ) : (
            <div className="flex-1 flex items-center justify-center text-text-muted">Loading...</div>
          )}
        </div>
      </div>
    </AppShell>
  );
}

const projectTitleOf = (projects: Project[]) => (id: number) => projects.find((p) => p.id === id)?.title ?? null;

interface NoteViewProps {
  note: Note;
  projects: Project[];
  knownTags: string[];
  /** In the Inbox state: File is the main action and the Details strip starts open. */
  inbox: boolean;
  backTo: string;
  onEdit: () => void;
  onDelete: () => void;
  onChange: (note: Note) => void;
}

/**
 * One open note, reading first (fix item 61): title with Edit (and File for an inbox item), a
 * ⋯ menu for Archive and Delete, one line of facts, the Details strip, then the body.
 */
function NoteView({ note, projects, knownTags, inbox, backTo, onEdit, onDelete, onChange }: NoteViewProps) {
  const { save, busy, error } = useNoteUpdate(note, onChange);
  const actions = noteStateActions(note.state);
  const stateLabel = note.state === 'inbox' ? 'In inbox' : note.state === 'archived' ? 'Archived' : null;
  return (
    <div className="flex-1 overflow-y-auto p-4 sm:p-6">
      <div className="max-w-3xl mx-auto">
        <div className="flex items-center gap-2 mb-1">
          <Link
            to={backTo}
            aria-label="Back to notes"
            title="Back to notes"
            className="md:hidden -ml-2 p-1.5 rounded text-text-muted hover:text-text-primary hover:bg-surface-tertiary"
          >
            <ArrowLeft className="w-5 h-5" />
          </Link>
          <h1 className="flex-1 min-w-0 text-2xl font-semibold text-text-primary truncate">
            {note.title || 'Untitled'}
          </h1>
          <div className="flex items-center gap-2 flex-shrink-0">
            <Button variant="tonal" className="!px-3 !py-1.5 text-sm" onClick={onEdit}>
              Edit
            </Button>
            {inbox && actions.includes('file') && (
              <Button className="!px-3 !py-1.5 text-sm" disabled={busy} onClick={() => void save({ state: 'filed' })}>
                File
              </Button>
            )}
            <OverflowMenu
              label="Note actions"
              items={[
                {
                  label: 'Archive',
                  hidden: !actions.includes('archive'),
                  disabled: busy,
                  onSelect: () => void save({ state: 'archived' }),
                },
                {
                  label: 'Unarchive',
                  hidden: inbox || !actions.includes('file'),
                  disabled: busy,
                  onSelect: () => void save({ state: 'filed' }),
                },
                { label: 'Delete', danger: true, onSelect: onDelete },
              ]}
            />
          </div>
        </div>
        <p className="text-xs text-text-muted mb-3">
          {[noteKindLabel(note.kind), stateLabel].filter(Boolean).join(' · ')}
          {' · '}Updated {formatDateTime(note.updatedAt)}
        </p>
        {error && <p role="alert" className="mb-3 text-xs text-error">{error}</p>}
        {safeHttpUrl(note.url) && (
          <a
            href={safeHttpUrl(note.url) ?? undefined}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 mb-3 px-3 py-1.5 rounded-md border border-border-default bg-surface-tertiary text-sm text-accent hover:bg-surface-elevated"
          >
            <ExternalLink size={14} aria-hidden="true" /> Open link
          </a>
        )}
        <div className="mb-6">
          <NoteDetails note={note} projects={projects} knownTags={knownTags} onChange={onChange} defaultOpen={inbox} />
        </div>
        <Markdown>{note.bodyMd}</Markdown>
      </div>
    </div>
  );
}
